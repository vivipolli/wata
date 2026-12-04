// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title OracleManager
 * @notice Registry of the accounts that may submit period scores to the escrow. The owner changes in two
 * steps (propose, then accept by the new owner), so ownership can never be handed to an address nobody
 * controls. For the pilot the owner is the escrow's 2-of-3 administration account.
 */
contract OracleManager {
    address public owner;
    address public pendingOwner;
    mapping(address => bool) public authorizedOracles;
    address[] public oraclesList;

    event OracleAuthorized(address indexed oracle, uint256 timestamp);
    event OracleRevoked(address indexed oracle, uint256 timestamp);
    event OwnershipProposed(address indexed currentOwner, address indexed proposedOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    modifier onlyOwner() {
        require(msg.sender == owner, "Only owner can call this function");
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    /// @notice Names the next owner. Nothing changes until that account calls acceptOwnership.
    function proposeOwner(address newOwner) external onlyOwner {
        require(newOwner != address(0), "Invalid owner address");
        pendingOwner = newOwner;
        emit OwnershipProposed(msg.sender, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "Only pending owner can accept");
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    function authorizeOracle(address oracle) external onlyOwner {
        require(oracle != address(0), "Invalid oracle address");
        require(!authorizedOracles[oracle], "Oracle already authorized");

        authorizedOracles[oracle] = true;
        oraclesList.push(oracle);

        emit OracleAuthorized(oracle, block.timestamp);
    }

    function revokeOracle(address oracle) external onlyOwner {
        require(authorizedOracles[oracle], "Oracle not authorized");

        authorizedOracles[oracle] = false;

        // Remove from oraclesList
        for (uint256 i = 0; i < oraclesList.length; i++) {
            if (oraclesList[i] == oracle) {
                oraclesList[i] = oraclesList[oraclesList.length - 1];
                oraclesList.pop();
                break;
            }
        }

        emit OracleRevoked(oracle, block.timestamp);
    }

    function isAuthorizedOracle(address oracle) external view returns (bool) {
        return authorizedOracles[oracle];
    }

    function getAuthorizedOracles() external view returns (address[] memory) {
        return oraclesList;
    }

    function getOracleCount() external view returns (uint256) {
        return oraclesList.length;
    }
}
