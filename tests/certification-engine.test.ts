// certification-engine.test.ts
import { describe, expect, it, vi, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface Certification {
  status: string;
  level: string;
  timestamp: number;
  certifier: string;
  metrics: {
    recycleRate: number;
    transportTime: number;
    wasteTypeMatch: boolean;
    fraudScore: number;
  };
  metadata: string;
  revoked: boolean;
  revocationReason: string | null;
}

interface ComplianceRule {
  minRecycleRate: number;
  maxTransportTime: number;
  requireWasteTypeMatch: boolean;
  maxFraudScore: number;
  active: boolean;
}

interface AuditLog {
  actor: string;
  action: string;
  timestamp: number;
  details: string;
}

interface ContractState {
  paused: boolean;
  admin: string;
  certificateCounter: number;
  batchCertifications: Map<number, Certification>;
  complianceRules: Map<number, ComplianceRule>;
  auditLogs: Map<string, AuditLog>; // Key as `${batchId}-${logId}`
  ruleCounter: number;
}

// Mock contract implementation
class CertificationEngineMock {
  private state: ContractState = {
    paused: false,
    admin: "deployer",
    certificateCounter: 0,
    batchCertifications: new Map(),
    complianceRules: new Map(),
    auditLogs: new Map(),
    ruleCounter: 0,
  };

  private ERR_UNAUTHORIZED = 100;
  private ERR_INVALID_BATCH = 101;
  private ERR_ALREADY_CERTIFIED = 102;
  private ERR_COMPLIANCE_FAIL = 103;
  private ERR_PAUSED = 104;
  private ERR_INVALID_RULE = 105;
  private ERR_INVALID_METRIC = 106;
  private ERR_NO_DATA = 107;
  private ERR_INVALID_OWNER = 108;
  private ERR_REVOCATION_FAIL = 109;
  private ERR_METADATA_TOO_LONG = 110;
  private MAX_METADATA_LEN = 500;

  // Mocked fetchBatchData - in real, calls other contracts
  private fetchBatchData(batchId: number): ClarityResponse<{
    recycleRate: number;
    transportTime: number;
    wasteTypeMatch: boolean;
    fraudScore: number;
  }> {
    // Simulate data fetch
    return { ok: true, value: { recycleRate: 85, transportTime: 72000, wasteTypeMatch: true, fraudScore: 5 } };
  }

  // Mocked getOwner from NFT
  private getBatchOwner(batchId: number, caller: string): ClarityResponse<string> {
    return { ok: true, value: caller }; // Assume caller is owner for tests
  }

  // Mocked token transfer
  private triggerReward(): ClarityResponse<boolean> {
    return { ok: true, value: true };
  }

  private logAudit(batchId: number, action: string, details: string): ClarityResponse<boolean> {
    const logId = this.state.certificateCounter + 1; // Simplified
    const key = `${batchId}-${logId}`;
    this.state.auditLogs.set(key, {
      actor: "tx-sender", // Mocked
      action,
      timestamp: Date.now(),
      details,
    });
    return { ok: true, value: true };
  }

  pauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = true;
    return { ok: true, value: true };
  }

  unpauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = false;
    return { ok: true, value: true };
  }

  setAdmin(caller: string, newAdmin: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.admin = newAdmin;
    return { ok: true, value: true };
  }

  addComplianceRule(
    caller: string,
    minRecycleRate: number,
    maxTransportTime: number,
    requireWasteTypeMatch: boolean,
    maxFraudScore: number
  ): ClarityResponse<number> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const ruleId = this.state.ruleCounter + 1;
    this.state.complianceRules.set(ruleId, {
      minRecycleRate,
      maxTransportTime,
      requireWasteTypeMatch,
      maxFraudScore,
      active: true,
    });
    this.state.ruleCounter = ruleId;
    return { ok: true, value: ruleId };
  }

  deactivateRule(caller: string, ruleId: number): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    const rule = this.state.complianceRules.get(ruleId);
    if (!rule) {
      return { ok: false, value: this.ERR_INVALID_RULE };
    }
    this.state.complianceRules.set(ruleId, { ...rule, active: false });
    return { ok: true, value: true };
  }

  certifyBatch(
    caller: string,
    batchId: number,
    ruleId: number,
    metadata: string
  ): ClarityResponse<string> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    if (this.state.batchCertifications.has(batchId)) {
      return { ok: false, value: this.ERR_ALREADY_CERTIFIED };
    }
    const ownerResp = this.getBatchOwner(batchId, caller);
    if (!ownerResp.ok || ownerResp.value !== caller) {
      return { ok: false, value: this.ERR_INVALID_OWNER };
    }
    if (metadata.length > this.MAX_METADATA_LEN) {
      return { ok: false, value: this.ERR_METADATA_TOO_LONG };
    }
    const rule = this.state.complianceRules.get(ruleId);
    if (!rule || !rule.active) {
      return { ok: false, value: this.ERR_INVALID_RULE };
    }
    const metricsResp = this.fetchBatchData(batchId);
    if (!metricsResp.ok) {
      return metricsResp as ClarityResponse<string>;
    }
    const metrics = metricsResp.value;
    const level = this.calculateComplianceLevel(metrics, rule);
    if (level === "failed") {
      this.state.batchCertifications.set(batchId, {
        status: "failed",
        level: "none",
        timestamp: Date.now(),
        certifier: caller,
        metrics: {
          recycleRate: metrics.recycleRate,
          transportTime: metrics.transportTime,
          wasteTypeMatch: metrics.wasteTypeMatch,
          fraudScore: metrics.fraudScore,
        },
        metadata,
        revoked: false,
        revocationReason: null,
      });
      this.logAudit(batchId, "failed", "Compliance check failed");
      return { ok: false, value: this.ERR_COMPLIANCE_FAIL };
    }
    this.state.batchCertifications.set(batchId, {
      status: "certified",
      level,
      timestamp: Date.now(),
      certifier: caller,
      metrics: {
        recycleRate: metrics.recycleRate,
        transportTime: metrics.transportTime,
        wasteTypeMatch: metrics.wasteTypeMatch,
        fraudScore: metrics.fraudScore,
      },
      metadata,
      revoked: false,
      revocationReason: null,
    });
    this.triggerReward();
    this.logAudit(batchId, "certified", `Level: ${level}`);
    this.state.certificateCounter += 1;
    return { ok: true, value: level };
  }

  private calculateComplianceLevel(
    metrics: { recycleRate: number; transportTime: number; wasteTypeMatch: boolean; fraudScore: number },
    rule: ComplianceRule
  ): string {
    if (
      metrics.recycleRate >= rule.minRecycleRate &&
      metrics.transportTime <= rule.maxTransportTime &&
      (!rule.requireWasteTypeMatch || metrics.wasteTypeMatch) &&
      metrics.fraudScore <= rule.maxFraudScore
    ) {
      if (metrics.recycleRate >= rule.minRecycleRate + 10) return "gold";
      if (metrics.recycleRate >= rule.minRecycleRate) return "silver";
      return "bronze";
    }
    return "failed";
  }

  revokeCertificate(caller: string, batchId: number, reason: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const cert = this.state.batchCertifications.get(batchId);
    if (!cert || cert.revoked) {
      return { ok: false, value: this.ERR_REVOCATION_FAIL };
    }
    this.state.batchCertifications.set(batchId, { ...cert, revoked: true, revocationReason: reason });
    this.logAudit(batchId, "revoked", reason);
    return { ok: true, value: true };
  }

  getCertification(batchId: number): ClarityResponse<Certification | null> {
    return { ok: true, value: this.state.batchCertifications.get(batchId) ?? null };
  }

  getComplianceRule(ruleId: number): ClarityResponse<ComplianceRule | null> {
    return { ok: true, value: this.state.complianceRules.get(ruleId) ?? null };
  }

  getAuditLog(batchId: number, logId: number): ClarityResponse<AuditLog | null> {
    const key = `${batchId}-${logId}`;
    return { ok: true, value: this.state.auditLogs.get(key) ?? null };
  }

  isPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.paused };
  }

  getAdmin(): ClarityResponse<string> {
    return { ok: true, value: this.state.admin };
  }

  getCertificateCount(): ClarityResponse<number> {
    return { ok: true, value: this.state.certificateCounter };
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  user1: "wallet_1",
  user2: "wallet_2",
};

describe("CertificationEngine Contract", () => {
  let contract: CertificationEngineMock;

  beforeEach(() => {
    contract = new CertificationEngineMock();
    vi.resetAllMocks();
  });

  it("should allow admin to add compliance rule", () => {
    const addRule = contract.addComplianceRule(accounts.deployer, 80, 86400, true, 10);
    expect(addRule).toEqual({ ok: true, value: 1 });

    const rule = contract.getComplianceRule(1);
    expect(rule).toEqual({
      ok: true,
      value: { minRecycleRate: 80, maxTransportTime: 86400, requireWasteTypeMatch: true, maxFraudScore: 10, active: true },
    });
  });

  it("should prevent non-admin from adding rule", () => {
    const addRule = contract.addComplianceRule(accounts.user1, 80, 86400, true, 10);
    expect(addRule).toEqual({ ok: false, value: 100 });
  });

  it("should certify batch successfully", () => {
    contract.addComplianceRule(accounts.deployer, 80, 86400, true, 10);
    const certify = contract.certifyBatch(accounts.user1, 1, 1, "Test metadata");
    expect(certify).toEqual({ ok: true, value: "silver" });

    const cert = contract.getCertification(1);
    expect(cert).toEqual({
      ok: true,
      value: expect.objectContaining({ status: "certified", level: "silver", revoked: false }),
    });
  });

  it("should fail certification on low recycle rate", () => {
    contract.addComplianceRule(accounts.deployer, 90, 86400, true, 10);
    // Override fetchBatchData for this test
    const originalFetch = contract["fetchBatchData"];
    contract["fetchBatchData"] = () => ({ ok: true, value: { recycleRate: 85, transportTime: 72000, wasteTypeMatch: true, fraudScore: 5 } });
    const certify = contract.certifyBatch(accounts.user1, 1, 1, "Test metadata");
    expect(certify).toEqual({ ok: false, value: 103 });

    const cert = contract.getCertification(1);
    expect(cert).toEqual({
      ok: true,
      value: expect.objectContaining({ status: "failed", level: "none" }),
    });
    contract["fetchBatchData"] = originalFetch;
  });

  it("should prevent certification when paused", () => {
    contract.pauseContract(accounts.deployer);
    const certify = contract.certifyBatch(accounts.user1, 1, 1, "Test metadata");
    expect(certify).toEqual({ ok: false, value: 104 });
  });

  it("should allow admin to revoke certificate", () => {
    contract.addComplianceRule(accounts.deployer, 80, 86400, true, 10);
    contract.certifyBatch(accounts.user1, 1, 1, "Test metadata");
    const revoke = contract.revokeCertificate(accounts.deployer, 1, "Fraud detected");
    expect(revoke).toEqual({ ok: true, value: true });

    const cert = contract.getCertification(1);
    expect(cert).toEqual({
      ok: true,
      value: expect.objectContaining({ revoked: true, revocationReason: "Fraud detected" }),
    });
  });

  it("should prevent non-admin from revoking", () => {
    contract.addComplianceRule(accounts.deployer, 80, 86400, true, 10);
    contract.certifyBatch(accounts.user1, 1, 1, "Test metadata");
    const revoke = contract.revokeCertificate(accounts.user1, 1, "Fraud detected");
    expect(revoke).toEqual({ ok: false, value: 100 });
  });

  it("should deactivate rule", () => {
    contract.addComplianceRule(accounts.deployer, 80, 86400, true, 10);
    const deactivate = contract.deactivateRule(accounts.deployer, 1);
    expect(deactivate).toEqual({ ok: true, value: true });

    const rule = contract.getComplianceRule(1);
    expect(rule).toEqual({
      ok: true,
      value: expect.objectContaining({ active: false }),
    });
  });

  it("should prevent certification with inactive rule", () => {
    contract.addComplianceRule(accounts.deployer, 80, 86400, true, 10);
    contract.deactivateRule(accounts.deployer, 1);
    const certify = contract.certifyBatch(accounts.user1, 1, 1, "Test metadata");
    expect(certify).toEqual({ ok: false, value: 105 });
  });

  it("should prevent metadata exceeding max length", () => {
    contract.addComplianceRule(accounts.deployer, 80, 86400, true, 10);
    const longMetadata = "a".repeat(501);
    const certify = contract.certifyBatch(accounts.user1, 1, 1, longMetadata);
    expect(certify).toEqual({ ok: false, value: 110 });
  });

  it("should log audits correctly", () => {
    contract.addComplianceRule(accounts.deployer, 80, 86400, true, 10);
    contract.certifyBatch(accounts.user1, 1, 1, "Test metadata");
    const log = contract.getAuditLog(1, 1); // Assuming logId=1
    expect(log).toEqual({
      ok: true,
      value: expect.objectContaining({ action: "certified" }),
    });
  });
});