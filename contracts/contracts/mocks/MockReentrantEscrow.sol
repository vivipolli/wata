// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Test-only escrow that answers the gate's reads with a pending HYBRID period and, when the
/// gate calls approve or reject, tries to call the gate's decide again for the same period.
interface IGateLike {
    function decide(bytes32, uint256, uint256, bytes32, uint8, bytes32) external returns (bool);
}

contract MockReentrantEscrow {
    struct Agreement {
        address producer;
        address funder;
        uint256 periodAmount;
        uint8 scoreThreshold;
        uint8 mode;
        bool active;
        uint256 deposited;
        uint256 released;
        uint256 refunded;
        uint256 committed;
        uint32 periodCount;
        uint32 periodsOpened;
    }

    struct Period {
        uint8 state;
        bytes32 auditHash;
        uint8 score;
        uint16 scoreVersion;
        address submitter;
        uint64 approvalDeadline;
    }

    address public admin;
    IGateLike public gate;
    bytes32 public mandateId;
    bytes32 public auditHash;
    uint256 public approvals;
    bool public reentryReverted;

    constructor(address admin_, bytes32 auditHash_) {
        admin = admin_;
        auditHash = auditHash_;
    }

    function arm(address gate_, bytes32 mandateId_) external {
        gate = IGateLike(gate_);
        mandateId = mandateId_;
    }

    function getAgreement(uint256) external pure returns (Agreement memory a) {
        a.mode = 1;
        a.active = true;
        a.periodAmount = 1;
    }

    function getPeriod(uint256, uint256) external view returns (Period memory p) {
        p.state = 1;
        p.auditHash = auditHash;
        p.approvalDeadline = uint64(block.timestamp + 1 days);
    }

    function approve(uint256 agreementId, uint256 periodId, bytes32) external {
        approvals++;
        try gate.decide(mandateId, agreementId, periodId, auditHash, 1, bytes32(0)) {
            reentryReverted = false;
        } catch {
            reentryReverted = true;
        }
    }

    function reject(uint256, uint256, bytes32) external {}
}
