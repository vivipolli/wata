# CoorRe

`CoorReMandateGate.sol` and `IPeriodEscrow.sol` are part of CoorRe, authored by Clarkson Bartalini and Ramon Porto, licensed under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0).

Both files are kept byte-identical to the source verified on Sourcify for the gate deployed on Hedera testnet as 0.0.11181592 (EVM 0x0000000000000000000000000000000000aa9e18): compiler 0.8.28, optimizer 200 runs, viaIR, EVM paris. The verified source carries no license header, so this notice records authorship and license without editing the files; editing them would change the metadata hash and break the comparison with the verified bytecode.

`test/CoorReMandateGate.test.js` pins the hash of the executable bytecode (immutables zeroed, metadata removed) and fails if the source drifts.
