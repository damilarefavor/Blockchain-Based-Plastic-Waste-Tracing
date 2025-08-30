;; CertificationEngine.clar
;; Core contract for certifying plastic waste batches for circular economy compliance.
;; Evaluates batch data against rules and issues certificates.

;; Constants
(define-constant ERR-UNAUTHORIZED u100)
(define-constant ERR-INVALID-BATCH u101)
(define-constant ERR-ALREADY-CERTIFIED u102)
(define-constant ERR-COMPLIANCE-FAIL u103)
(define-constant ERR-INVALID-RULE u105)
(define-constant ERR-NO-DATA u107)
(define-constant ERR-INVALID-OWNER u108)
(define-constant ERR-METADATA-TOO-LONG u110)
(define-constant MAX-METADATA-LEN u500)
(define-constant DEFAULT-RECYCLE-RATE u80)

;; Data Variables
(define-data-var admin principal tx-sender)
(define-data-var certificate-counter uint u0)

;; Data Maps
(define-map batch-certifications
  { batch-id: uint }
  {
    status: (string-ascii 20), ;; "pending", "certified", "failed"
    level: (string-ascii 10), ;; "bronze", "silver", "gold"
    timestamp: uint,
    certifier: principal,
    metrics: { recycle-rate: uint, fraud-score: uint },
    metadata: (string-utf8 500)
  }
)

(define-map compliance-rules
  { rule-id: uint }
  { min-recycle-rate: uint, max-fraud-score: uint, active: bool }
)

(define-map audit-logs
  { batch-id: uint, log-id: uint }
  { action: (string-ascii 50), timestamp: uint, details: (string-utf8 200) }
)

;; Contract Principals
(define-data-var nft-contract principal 'SP000000000000000000002Q6VF78.batch-nft)
(define-data-var incentive-contract principal 'SP000000000000000000002Q6VF78.incentive-token)

;; Trait Definitions
(define-trait nft-trait
  ((get-owner (uint) (response principal uint)))
)

(define-trait token-trait
  ((transfer (uint principal principal) (response bool uint)))
)

;; Private Functions
(define-private (log-audit (batch-id uint) (action (string-ascii 50)) (details (string-utf8 200)))
  (map-set audit-logs
    { batch-id: batch-id, log-id: (+ (var-get certificate-counter) u1) }
    { action: action, timestamp: block-height, details: details }
  )
  (ok true)
)

(define-private (calculate-compliance-level (metrics { recycle-rate: uint, fraud-score: uint }) (rule { min-recycle-rate: uint, max-fraud-score: uint }))
  (if (and
        (>= (get recycle-rate metrics) (get min-recycle-rate rule))
        (<= (get fraud-score metrics) (get max-fraud-score rule)))
    (if (>= (get recycle-rate metrics) (+ (get min-recycle-rate rule) u10))
      "gold"
      "silver")
    "failed")
)

(define-private (fetch-batch-data (batch-id uint))
  (ok { recycle-rate: u85, fraud-score: u5 }) ;; Mocked for simplicity
)

;; Public Functions
(define-public (add-compliance-rule (min-recycle-rate uint) (max-fraud-score uint))
  (let ((rule-id (+ (var-get certificate-counter) u1)))
    (asserts! (is-eq tx-sender (var-get admin)) (err ERR-UNAUTHORIZED))
    (map-set compliance-rules
      { rule-id: rule-id }
      { min-recycle-rate: min-recycle-rate, max-fraud-score: max-fraud-score, active: true }
    )
    (var-set certificate-counter rule-id)
    (ok rule-id)
  )
)

(define-public (certify-batch (batch-id uint) (rule-id uint) (metadata (string-utf8 500)))
  (begin
    (asserts! (is-none (map-get? batch-certifications { batch-id: batch-id })) (err ERR-ALREADY-CERTIFIED))
    (asserts! (<= (len metadata) MAX-METADATA-LEN) (err ERR-METADATA-TOO-LONG))
    (let
      (
        (owner (unwrap! (contract-call? .batch-nft get-owner batch-id) (err ERR-INVALID-BATCH)))
        (rule (unwrap! (map-get?-compliance-rules { rule-id: rule-id }) (err ERR-INVALID-RULE)))
        (metrics (unwrap! (fetch-batch-data batch-id) (err ERR-NO-DATA)))
        (level (calculate-compliance-level metrics rule))
      )
      (asserts! (is-eq tx-sender owner) (err ERR-INVALID-OWNER))
      (asserts! (get active rule) (err ERR-INVALID-RULE))
      (if (not (is-eq level "failed"))
        (begin
          (map-set batch-certifications
            { batch-id: batch-id }
            { status: "certified", level: level, timestamp: block-height, certifier: tx-sender, metrics: metrics, metadata: metadata }
          )
          (try! (contract-call? .incentive-token transfer u100 (as-contract tx-sender) tx-sender))
          (try! (log-audit batch-id "certified" (concat "Level: " level)))
          (var-set certificate-counter (+ (var-get certificate-counter) u1))
          (ok level)
        )
        (begin
          (map-set batch-certifications
            { batch-id: batch-id }
            { status: "failed", level: "none", timestamp: block-height, certifier: tx-sender, metrics: metrics, metadata: metadata }
          )
          (try! (log-audit batch-id "failed" "Compliance check failed"))
          (err ERR-COMPLIANCE-FAIL)
        )
      )
    )
  )
)

;; Read-Only Functions
(define-read-only (get-certification (batch-id uint))
  (map-get? batch-certifications { batch-id: batch-id })
)

(define-read-only (get-compliance-rule (rule-id uint))
  (map-get? compliance-rules { rule-id: rule-id })
)

(define-read-only (get-audit-log (batch-id uint) (log-id uint))
  (map-get? audit-logs { batch-id: batch-id, log-id: log-id })
)