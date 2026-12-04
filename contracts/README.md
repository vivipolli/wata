# Contracts

Solidity 0.8.28, compiled with Hardhat (EVM target `paris`).

| Contract | Role |
|---|---|
| `PESEscrowV3.sol` | Escrow per agreement, in tinybar: admin-fixed funder, a limit of periods per agreement, per-period scores (a below-threshold score can be reopened by the financial manager), AUTO or HYBRID governance, release that cannot be blocked by the recipient, refund, pending withdrawals, delayed change of the financial manager, replaceable OracleManager |
| `OracleManager.sol` | Authorizes the oracle accounts that may submit period scores; the owner changes in two steps (propose, accept) |
| `CoorReMandateGate.sol` | CoorRe mandate gate acting as the escrow's financial manager (CoorRe by Clarkson Bartalini and Ramon Porto, Apache-2.0; see `COORRE_NOTICE.md`). Reopen and the audit hash on approve and reject were added in v3.2, so its source no longer matches the v3.1 deployment verified on Sourcify; the new bytecode is pinned and needs a new verification after deployment |
| `mocks/` | Test-only contracts |

```bash
npx hardhat compile
npx hardhat test
```

Deployments run from the backend tooling (`backend/src/scripts/testnetDeployEscrow.ts`): staged, resumable, with explicit fee caps, a budget checked before each spending step and a `--dry-run` that lists every transaction. Bytecode is pinned by SHA-256 and checked before any deploy. Records of deployments and rehearsals are kept in `deployments/`.
