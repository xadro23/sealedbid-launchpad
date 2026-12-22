// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "../interfaces/IERC7984.sol";

/// @title MockConfidentialToken — test-only ERC-7984 subset
/// @notice Mirrors the cUSDCMock semantics SealedBidLaunchpad relies on:
///         operator authorization with expiry, encrypted balances ACL-allowed
///         to their owner, and confidentialTransferFrom moving
///         min(balance, amount) without reverting on insufficient balance,
///         returning the amount actually transferred. `mint` is a plaintext
///         test faucet — it does not exist on the real cUSDCMock, where test
///         balances come from minting USDCMock and wrapping it.
/// @dev Never deploy this as a real settlement token.
contract MockConfidentialToken is ZamaBscConfig, IERC7984 {
    mapping(address => euint64) private _balances;
    mapping(address => mapping(address => uint48)) private _operators;

    error NotOperator(address holder, address caller);

    function mint(address to, uint64 amount) external {
        euint64 updated = FHE.add(_balanceOrZero(to), FHE.asEuint64(amount));
        FHE.allowThis(updated);
        FHE.allow(updated, to);
        _balances[to] = updated;
    }

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function setOperator(address operator, uint48 until) external {
        _operators[msg.sender][operator] = until;
    }

    function isOperator(address holder, address operator) public view returns (bool) {
        return _operators[holder][operator] > block.timestamp;
    }

    function confidentialTransferFrom(address from, address to, euint64 amount)
        external
        returns (euint64 transferred)
    {
        if (msg.sender != from && !isOperator(from, msg.sender)) {
            revert NotOperator(from, msg.sender);
        }

        euint64 fromBalance = _balanceOrZero(from);
        transferred = FHE.min(fromBalance, amount);

        euint64 newFrom = FHE.sub(fromBalance, transferred);
        FHE.allowThis(newFrom);
        FHE.allow(newFrom, from);
        _balances[from] = newFrom;

        euint64 newTo = FHE.add(_balanceOrZero(to), transferred);
        FHE.allowThis(newTo);
        FHE.allow(newTo, to);
        _balances[to] = newTo;

        FHE.allowThis(transferred);
        FHE.allow(transferred, msg.sender);
        FHE.allow(transferred, from);
        FHE.allow(transferred, to);
    }

    function _balanceOrZero(address account) private returns (euint64) {
        euint64 balance = _balances[account];
        if (!FHE.isInitialized(balance)) {
            balance = FHE.asEuint64(0);
            FHE.allowThis(balance);
            FHE.allow(balance, account);
            _balances[account] = balance;
        }
        return balance;
    }
}
