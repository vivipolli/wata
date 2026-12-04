// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IOracleManager {
    function isAuthorizedOracle(address oracle) external view returns (bool);
}

/**
 * @title PESEscrowV3
 * @notice Per-agreement escrow for payment for environmental services. Funds sit in the contract
 * and only leave it to the producer of the agreement that holds them, after an authorized oracle
 * submitted a score and (in HYBRID mode) a financial manager approved it in a second step.
 *
 * Units: every amount (periodAmount, deposited, released, refunded, committed, payouts) is in the
 * native coin's base unit as the EVM sees it. On Hedera that is tinybar (1 HBAR = 10^8 tinybar):
 * verified on testnet, where 600000000 deposited was read back as 600000000 with
 * depositedUnit "tinybar" (contracts/deployments/hedera-testnet-escrow-v3.json). A wallet that
 * sends value through the JSON-RPC relay states msg.value in weibar (10^-18 HBAR) and the relay
 * converts it to tinybar; the conversion belongs to the caller, never to this contract.
 *
 * Funder: fixed by the admin when the agreement is created (changeable by the admin only while
 * nothing was deposited). Only that account can deposit, so nobody can take over an agreement by
 * depositing first.
 *
 * Periods: an agreement carries periodCount, the number of distinct periods it may ever open
 * (period ids are free labels chosen by the oracle's backend, so the limit counts periods, not ids).
 * That bounds what one oracle key can burn or commit: no more than periodCount periods, never more
 * than the agreement's own deposit. Only the admin can raise it (extendPeriods), never lower it.
 *
 * Period state machine (per agreement and period id):
 *   None            -> BelowThreshold   score < threshold (a failed score is re-scored only by reopen())
 *   BelowThreshold  -> Reopened         reopen() by the financial manager, with a reason hash, at most
 *                                       MAX_REOPENINGS times per period; the oracle may then submit a new
 *                                       score (new audit hash) in any mode
 *   None            -> Approved         AUTO, score >= threshold (period amount committed)
 *   None            -> PendingApproval  HYBRID, score >= threshold (waits for the financial manager)
 *   PendingApproval -> Approved         approve() by the financial manager, before the deadline, agreement active
 *   PendingApproval -> Rejected         reject() by the financial manager
 *   PendingApproval -> InReview         expire() by anyone after the deadline
 *   Rejected        -> (resubmission)   only a manager rejection can be re-scored, and in HYBRID only,
 *   InReview        -> (resubmission)   so a new score always goes back through the manager
 *   Rejected/InReview -> ClosedNoPay    closeNoPay() by the admin (final)
 *   Approved        -> Released         release() by anyone (final)
 * ClosedNoPay and Released are final; BelowThreshold is final once MAX_REOPENINGS is used.
 *
 * Financial manager change: while the contract has no agreement the admin sets it at once (wiring of the
 * CoorRe gate right after deploy); from the first agreement on the change is proposed, becomes valid only
 * after managerChangeDelay, and the admin applies or cancels it. The delay is fixed at deploy.
 */
contract PESEscrowV3 {
    enum GovernanceMode { AUTO, HYBRID }
    // BelowThreshold and Reopened are appended so the existing values keep their on-chain numbers.
    enum PeriodState { None, PendingApproval, Approved, Released, Rejected, InReview, ClosedNoPay, BelowThreshold, Reopened }

    struct Agreement {
        address producer;
        address funder;
        uint256 periodAmount;
        uint8 scoreThreshold;
        GovernanceMode mode;
        bool active;
        uint256 deposited;
        uint256 released;
        uint256 refunded;
        uint256 committed;
        uint32 periodCount;
        uint32 periodsOpened;
    }

    struct Period {
        PeriodState state;
        bytes32 auditHash;
        uint8 score;
        uint16 scoreVersion;
        address submitter;
        uint64 approvalDeadline;
    }

    /// @notice Longest wait a HYBRID period may be given for approval (also keeps the deadline far from uint64 overflow).
    uint256 public constant MAX_APPROVAL_WINDOW = 30 days;
    /// @notice Longest delay a financial manager change may be given.
    uint256 public constant MAX_MANAGER_CHANGE_DELAY = 30 days;
    /// @notice Most periods one agreement may ever open.
    uint32 public constant MAX_PERIODS = 1000;
    /// @notice Times the financial manager may reopen the same below-threshold period.
    uint8 public constant MAX_REOPENINGS = 2;
    /// @notice Gas forwarded when paying a producer or funder. A recipient that needs more, or burns it, has
    /// its payout kept as a pending withdrawal, which it pulls with all the gas it wants.
    uint256 public constant PAYOUT_GAS = 100_000;

    address public admin;
    address public pendingAdmin;
    address public financialManager;
    address public pendingFinancialManager;
    uint256 public pendingFinancialManagerEffectiveAt;
    uint256 public immutable managerChangeDelay;
    IOracleManager public oracleManager;
    uint256 public approvalWindow;
    bool public paused;

    uint256 public agreementCount;
    uint256 public totalLiabilities;

    mapping(uint256 => Agreement) private agreements;
    mapping(uint256 => mapping(uint256 => Period)) private periods;
    mapping(uint256 => mapping(uint256 => uint8)) public reopenings;
    mapping(bytes32 => bool) public usedAuditHash;
    mapping(address => uint256) public pendingWithdrawals;

    uint256 private reentrancyStatus = 1;

    error NotAdmin();
    error NotOracle();
    error NotFinancialManager();
    error NotPendingAdmin();
    error AuditHashMismatch();
    error PeriodLimitReached();
    error ReopenLimitReached();
    error TimelockRequired();
    error NotAContract();
    error NotFunder();
    error ZeroAddress();
    error ZeroValue();
    error InvalidParams();
    error AgreementNotFound();
    error AgreementInactive();
    error ScoreOutOfRange();
    error AuditHashUsed();
    error InvalidState();
    error InsufficientFreeBalance();
    error SameAccount();
    error DeadlinePassed();
    error DeadlineNotReached();
    error NothingPending();
    error ExceedsExcess();
    error ExceedsFree();
    error ContractPaused();
    error DirectDepositNotAllowed();
    error Reentrancy();
    error TransferFailed();

    event AgreementCreated(uint256 indexed agreementId, address indexed producer, address indexed funder, uint256 periodAmount, uint8 scoreThreshold, GovernanceMode mode, uint32 periodCount);
    event PeriodsExtended(uint256 indexed agreementId, uint32 previousCount, uint32 newCount);
    event PeriodReopened(uint256 indexed agreementId, uint256 indexed periodId, address indexed by, bytes32 auditHash, bytes32 reasonHash, uint8 reopening);
    event FunderChanged(uint256 indexed agreementId, address indexed previousFunder, address indexed newFunder);
    event Deposited(uint256 indexed agreementId, address indexed funder, uint256 amount);
    event BatchSubmitted(uint256 indexed agreementId, uint256 indexed periodId, bytes32 auditHash, uint8 score, uint16 scoreVersion, PeriodState state);
    event PeriodApproved(uint256 indexed agreementId, uint256 indexed periodId, address indexed approver);
    event PeriodExpired(uint256 indexed agreementId, uint256 indexed periodId);
    event PeriodRejected(uint256 indexed agreementId, uint256 indexed periodId, address indexed by);
    event PeriodReleased(uint256 indexed agreementId, uint256 indexed periodId, address indexed producer, uint256 amount);
    event PayoutDeferred(address indexed to, uint256 amount);
    event PendingWithdrawn(address indexed owner, address indexed to, uint256 amount);
    event ClosedNoPay(uint256 indexed agreementId, uint256 indexed periodId);
    event Refunded(uint256 indexed agreementId, address indexed funder, uint256 amount);
    event ExcessWithdrawn(address indexed to, uint256 amount);
    event AgreementDeactivated(uint256 indexed agreementId);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event AdminProposed(address indexed current, address indexed proposed);
    event AdminChanged(address indexed previousAdmin, address indexed newAdmin);
    event FinancialManagerChanged(address indexed previousManager, address indexed newManager);
    event FinancialManagerProposed(address indexed currentManager, address indexed proposedManager, uint256 effectiveAt);
    event FinancialManagerChangeCancelled(address indexed proposedManager);
    event OracleManagerChanged(address indexed previousOracleManager, address indexed newOracleManager);
    event ApprovalWindowChanged(uint256 previousWindow, uint256 newWindow);

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlyFinancialManager() {
        if (msg.sender != financialManager) revert NotFinancialManager();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    modifier nonReentrant() {
        if (reentrancyStatus != 1) revert Reentrancy();
        reentrancyStatus = 2;
        _;
        reentrancyStatus = 1;
    }

    constructor(
        address _oracleManager,
        address _admin,
        address _financialManager,
        uint256 _approvalWindow,
        uint256 _managerChangeDelay
    ) {
        if (_oracleManager == address(0) || _admin == address(0) || _financialManager == address(0)) revert ZeroAddress();
        if (_approvalWindow == 0 || _approvalWindow > MAX_APPROVAL_WINDOW) revert InvalidParams();
        if (_managerChangeDelay == 0 || _managerChangeDelay > MAX_MANAGER_CHANGE_DELAY) revert InvalidParams();
        oracleManager = IOracleManager(_oracleManager);
        admin = _admin;
        financialManager = _financialManager;
        approvalWindow = _approvalWindow;
        managerChangeDelay = _managerChangeDelay;
    }

    /// @dev HBAR with no agreement attached would be unaccounted balance.
    receive() external payable {
        revert DirectDepositNotAllowed();
    }

    // ---------------------------------------------------------------------------------------
    // Agreements and deposits
    // ---------------------------------------------------------------------------------------

    /// @notice The admin fixes producer and funder up front; the funder can never be claimed by a deposit.
    function createAgreement(
        address producer,
        address funder,
        uint256 periodAmount,
        uint8 scoreThreshold,
        GovernanceMode mode,
        uint32 periodCount
    ) external onlyAdmin returns (uint256 agreementId) {
        if (producer == address(0) || funder == address(0)) revert ZeroAddress();
        if (producer == funder) revert SameAccount();
        if (periodAmount == 0 || scoreThreshold == 0 || scoreThreshold > 100) revert InvalidParams();
        if (periodCount == 0 || periodCount > MAX_PERIODS) revert InvalidParams();

        agreementId = agreementCount++;
        Agreement storage a = agreements[agreementId];
        a.producer = producer;
        a.funder = funder;
        a.periodAmount = periodAmount;
        a.scoreThreshold = scoreThreshold;
        a.mode = mode;
        a.active = true;
        a.periodCount = periodCount;

        emit AgreementCreated(agreementId, producer, funder, periodAmount, scoreThreshold, mode, periodCount);
    }

    /// @notice Raises the number of periods an agreement may open. It can never be lowered, so periods
    /// already opened are never orphaned and a producer's expected schedule is never cut short.
    function extendPeriods(uint256 agreementId, uint32 newCount) external onlyAdmin {
        Agreement storage a = _agreement(agreementId);
        if (newCount <= a.periodCount || newCount > MAX_PERIODS) revert InvalidParams();
        emit PeriodsExtended(agreementId, a.periodCount, newCount);
        a.periodCount = newCount;
    }

    /// @notice Corrects the funder of an agreement that holds no deposit yet. After the first deposit
    /// the funder is fixed for the life of the agreement.
    function setFunder(uint256 agreementId, address newFunder) external onlyAdmin {
        Agreement storage a = _agreement(agreementId);
        if (newFunder == address(0)) revert ZeroAddress();
        if (newFunder == a.producer) revert SameAccount();
        if (a.deposited != 0) revert InvalidState();
        emit FunderChanged(agreementId, a.funder, newFunder);
        a.funder = newFunder;
    }

    /// @notice Only the funder fixed by the admin can add funds to the agreement.
    function deposit(uint256 agreementId) external payable whenNotPaused {
        Agreement storage a = _agreement(agreementId);
        if (!a.active) revert AgreementInactive();
        if (msg.value == 0) revert ZeroValue();
        if (msg.sender != a.funder) revert NotFunder();
        a.deposited += msg.value;
        totalLiabilities += msg.value;
        emit Deposited(agreementId, msg.sender, msg.value);
    }

    function deactivateAgreement(uint256 agreementId) external onlyAdmin {
        _agreement(agreementId).active = false;
        emit AgreementDeactivated(agreementId);
    }

    // ---------------------------------------------------------------------------------------
    // Period lifecycle
    // ---------------------------------------------------------------------------------------

    /// @notice The oracle submits the score for a period. The audit hash can be used only once, ever.
    function submitBatch(
        uint256 agreementId,
        uint256 periodId,
        bytes32 auditHash,
        uint8 score,
        uint16 scoreVersion
    ) external whenNotPaused {
        if (!oracleManager.isAuthorizedOracle(msg.sender)) revert NotOracle();
        Agreement storage a = _agreement(agreementId);
        if (!a.active) revert AgreementInactive();
        if (score > 100) revert ScoreOutOfRange();
        if (auditHash == bytes32(0)) revert InvalidParams();
        if (usedAuditHash[auditHash]) revert AuditHashUsed();

        Period storage p = periods[agreementId][periodId];
        // A period can be scored again only after a human step: a period the financial manager rejected
        // or let expire (HYBRID only, so the new score goes back through the manager), or one the
        // manager reopened after a below-threshold score (reopen(), any mode).
        if (p.state == PeriodState.None) {
            if (a.periodsOpened >= a.periodCount) revert PeriodLimitReached();
            a.periodsOpened++;
        } else {
            bool reviewable = (p.state == PeriodState.Rejected || p.state == PeriodState.InReview) && a.mode == GovernanceMode.HYBRID;
            if (!reviewable && p.state != PeriodState.Reopened) revert InvalidState();
        }

        usedAuditHash[auditHash] = true;
        p.auditHash = auditHash;
        p.score = score;
        p.scoreVersion = scoreVersion;
        p.submitter = msg.sender;

        if (score < a.scoreThreshold) {
            p.state = PeriodState.BelowThreshold;
        } else if (a.mode == GovernanceMode.AUTO) {
            _commit(a);
            p.state = PeriodState.Approved;
        } else {
            p.state = PeriodState.PendingApproval;
            p.approvalDeadline = uint64(block.timestamp + approvalWindow);
        }

        emit BatchSubmitted(agreementId, periodId, auditHash, score, scoreVersion, p.state);
    }

    /// @notice Second step of HYBRID mode. The account that submitted the batch can never approve it.
    /// The auditHash is the score the manager looked at: if the period was scored again in the meantime, the call fails.
    function approve(uint256 agreementId, uint256 periodId, bytes32 auditHash) external onlyFinancialManager whenNotPaused {
        Agreement storage a = _agreement(agreementId);
        if (!a.active) revert AgreementInactive();
        Period storage p = periods[agreementId][periodId];
        if (p.state != PeriodState.PendingApproval) revert InvalidState();
        if (p.auditHash != auditHash) revert AuditHashMismatch();
        if (msg.sender == p.submitter) revert SameAccount();
        if (block.timestamp > p.approvalDeadline) revert DeadlinePassed();

        _commit(a);
        p.state = PeriodState.Approved;
        emit PeriodApproved(agreementId, periodId, msg.sender);
    }

    function reject(uint256 agreementId, uint256 periodId, bytes32 auditHash) external onlyFinancialManager {
        _agreement(agreementId);
        Period storage p = periods[agreementId][periodId];
        if (p.state != PeriodState.PendingApproval) revert InvalidState();
        if (p.auditHash != auditHash) revert AuditHashMismatch();
        p.state = PeriodState.Rejected;
        emit PeriodRejected(agreementId, periodId, msg.sender);
    }

    /// @notice Anyone can move an unapproved period to review once its deadline has passed.
    function expire(uint256 agreementId, uint256 periodId) external {
        _agreement(agreementId);
        Period storage p = periods[agreementId][periodId];
        if (p.state != PeriodState.PendingApproval) revert InvalidState();
        if (block.timestamp <= p.approvalDeadline) revert DeadlineNotReached();
        p.state = PeriodState.InReview;
        emit PeriodExpired(agreementId, periodId);
    }

    /// @notice Gives a below-threshold period a second look: the financial manager, naming the audit hash it
    /// looked at and the hash of its written reason, lets the oracle score the period again. At most
    /// MAX_REOPENINGS times per period, never by the account that submitted the score.
    function reopen(uint256 agreementId, uint256 periodId, bytes32 auditHash, bytes32 reasonHash) external onlyFinancialManager whenNotPaused {
        Agreement storage a = _agreement(agreementId);
        if (!a.active) revert AgreementInactive();
        Period storage p = periods[agreementId][periodId];
        if (p.state != PeriodState.BelowThreshold) revert InvalidState();
        if (p.auditHash != auditHash) revert AuditHashMismatch();
        if (reasonHash == bytes32(0)) revert InvalidParams();
        if (msg.sender == p.submitter) revert SameAccount();
        uint8 count = reopenings[agreementId][periodId];
        if (count >= MAX_REOPENINGS) revert ReopenLimitReached();
        reopenings[agreementId][periodId] = count + 1;
        p.state = PeriodState.Reopened;
        emit PeriodReopened(agreementId, periodId, msg.sender, auditHash, reasonHash, count + 1);
    }

    function closeNoPay(uint256 agreementId, uint256 periodId) external onlyAdmin {
        _agreement(agreementId);
        Period storage p = periods[agreementId][periodId];
        if (p.state != PeriodState.Rejected && p.state != PeriodState.InReview) revert InvalidState();
        p.state = PeriodState.ClosedNoPay;
        emit ClosedNoPay(agreementId, periodId);
    }

    /// @notice Pays the producer from the funds committed to this period. Anyone may call it.
    function release(uint256 agreementId, uint256 periodId) external whenNotPaused nonReentrant {
        Agreement storage a = _agreement(agreementId);
        Period storage p = periods[agreementId][periodId];
        if (p.state != PeriodState.Approved) revert InvalidState();

        uint256 amount = a.periodAmount;
        // Effects before the external call.
        p.state = PeriodState.Released;
        a.committed -= amount;
        a.released += amount;
        totalLiabilities -= amount;

        emit PeriodReleased(agreementId, periodId, a.producer, amount);
        _payout(a.producer, amount);
    }

    // ---------------------------------------------------------------------------------------
    // Withdrawals
    // ---------------------------------------------------------------------------------------

    /// @notice Pulls a payout that could not be pushed (for example the recipient refused the transfer).
    function withdrawPending() external nonReentrant {
        _withdrawPending(msg.sender, msg.sender);
    }

    /// @notice Same as withdrawPending, to another account of the owner's choice: for an owner that can
    /// sign calls but cannot receive HBAR. Only the owner of the pending amount can move it; the admin
    /// has no path to redirect it, so a payout can never be diverted from the account that earned it.
    function withdrawPendingTo(address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        _withdrawPending(msg.sender, to);
    }

    /// @notice Returns free (uncommitted) funds to the funder.
    function refund(uint256 agreementId, uint256 amount) external onlyAdmin nonReentrant {
        Agreement storage a = _agreement(agreementId);
        if (amount == 0) revert ZeroValue();
        if (amount > _free(a)) revert ExceedsFree();
        a.refunded += amount;
        totalLiabilities -= amount;
        emit Refunded(agreementId, a.funder, amount);
        _payout(a.funder, amount);
    }

    /// @notice Only the balance that no agreement or pending payout owns can be withdrawn.
    function withdrawExcess(uint256 amount) external onlyAdmin nonReentrant {
        if (amount == 0) revert ZeroValue();
        uint256 balance = address(this).balance;
        uint256 excess = balance > totalLiabilities ? balance - totalLiabilities : 0;
        if (amount > excess) revert ExceedsExcess();
        _send(admin, amount);
        emit ExcessWithdrawn(admin, amount);
    }

    // ---------------------------------------------------------------------------------------
    // Administration
    // ---------------------------------------------------------------------------------------

    function pause() external onlyAdmin {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyAdmin {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function proposeAdmin(address newAdmin) external onlyAdmin {
        if (newAdmin == address(0)) revert ZeroAddress();
        pendingAdmin = newAdmin;
        emit AdminProposed(msg.sender, newAdmin);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert NotPendingAdmin();
        emit AdminChanged(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }

    /// @notice Immediate change, allowed only while the contract has no agreement (wiring right after deploy).
    function setFinancialManager(address newManager) external onlyAdmin {
        if (newManager == address(0)) revert ZeroAddress();
        if (agreementCount != 0) revert TimelockRequired();
        emit FinancialManagerChanged(financialManager, newManager);
        financialManager = newManager;
        pendingFinancialManager = address(0);
        pendingFinancialManagerEffectiveAt = 0;
    }

    /// @notice Starts a change of the financial manager; it can be applied only after managerChangeDelay.
    function proposeFinancialManager(address newManager) external onlyAdmin {
        if (newManager == address(0)) revert ZeroAddress();
        if (newManager == financialManager) revert SameAccount();
        pendingFinancialManager = newManager;
        pendingFinancialManagerEffectiveAt = block.timestamp + managerChangeDelay;
        emit FinancialManagerProposed(financialManager, newManager, pendingFinancialManagerEffectiveAt);
    }

    function applyFinancialManager() external onlyAdmin {
        address newManager = pendingFinancialManager;
        if (newManager == address(0)) revert NothingPending();
        if (block.timestamp < pendingFinancialManagerEffectiveAt) revert DeadlineNotReached();
        emit FinancialManagerChanged(financialManager, newManager);
        financialManager = newManager;
        pendingFinancialManager = address(0);
        pendingFinancialManagerEffectiveAt = 0;
    }

    function cancelFinancialManagerChange() external onlyAdmin {
        address proposed = pendingFinancialManager;
        if (proposed == address(0)) revert NothingPending();
        pendingFinancialManager = address(0);
        pendingFinancialManagerEffectiveAt = 0;
        emit FinancialManagerChangeCancelled(proposed);
    }

    /// @notice Points the escrow to another OracleManager (for example after its owner key was lost).
    function setOracleManager(address newOracleManager) external onlyAdmin {
        if (newOracleManager == address(0)) revert ZeroAddress();
        if (newOracleManager.code.length == 0) revert NotAContract();
        emit OracleManagerChanged(address(oracleManager), newOracleManager);
        oracleManager = IOracleManager(newOracleManager);
    }

    function setApprovalWindow(uint256 newWindow) external onlyAdmin {
        if (newWindow == 0 || newWindow > MAX_APPROVAL_WINDOW) revert InvalidParams();
        emit ApprovalWindowChanged(approvalWindow, newWindow);
        approvalWindow = newWindow;
    }

    // ---------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------

    function getAgreement(uint256 agreementId) external view returns (Agreement memory) {
        return _agreement(agreementId);
    }

    function getPeriod(uint256 agreementId, uint256 periodId) external view returns (Period memory) {
        _agreement(agreementId);
        return periods[agreementId][periodId];
    }

    function freeBalance(uint256 agreementId) external view returns (uint256) {
        return _free(_agreement(agreementId));
    }

    // ---------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------

    function _agreement(uint256 agreementId) private view returns (Agreement storage a) {
        if (agreementId >= agreementCount) revert AgreementNotFound();
        a = agreements[agreementId];
    }

    function _free(Agreement storage a) private view returns (uint256) {
        return a.deposited - a.released - a.refunded - a.committed;
    }

    /// @dev Reserves one period amount from the agreement's own free balance.
    function _commit(Agreement storage a) private {
        if (_free(a) < a.periodAmount) revert InsufficientFreeBalance();
        a.committed += a.periodAmount;
    }

    /// @dev Pushes funds; if the recipient refuses, keeps them as a pending withdrawal (still a liability).
    function _payout(address to, uint256 amount) private {
        if (amount == 0) return;
        if (!_transfer(to, amount, PAYOUT_GAS)) {
            pendingWithdrawals[to] += amount;
            totalLiabilities += amount;
            emit PayoutDeferred(to, amount);
        }
    }

    function _withdrawPending(address owner, address to) private {
        uint256 amount = pendingWithdrawals[owner];
        if (amount == 0) revert NothingPending();
        pendingWithdrawals[owner] = 0;
        totalLiabilities -= amount;
        _send(to, amount);
        emit PendingWithdrawn(owner, to, amount);
    }

    function _send(address to, uint256 amount) private {
        if (!_transfer(to, amount, gasleft())) revert TransferFailed();
    }

    /// @dev Sends value without copying anything the recipient returns: a recipient that answers with a huge
    /// payload cannot make the caller run out of gas while the payload is copied into memory.
    function _transfer(address to, uint256 amount, uint256 gasLimit) private returns (bool ok) {
        assembly {
            ok := call(gasLimit, to, amount, 0, 0, 0, 0)
        }
    }
}
