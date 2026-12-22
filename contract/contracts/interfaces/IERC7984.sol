// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title Minimal ERC-7984 confidential token interface (settlement subset)
/// @notice Only the functions SealedBidLaunchpad actually calls or documents.
///         Verified 2026-12-22 against the live cUSDCMock on BNB Smart Chain
///         testnet (chain 97): proxy 0xbD875FBC6048461f703691793049Da082CeF9e78,
///         implementation 0xc2200ccdb8900a7678f0223528536332c2496795, name
///         "Confidential USDC (Mock)", symbol cUSDCMock, 6 decimals,
///         underlying() = USDCMock 0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc,
///         rate() = 1. All selectors below are present in the deployed
///         implementation bytecode, and confidentialBalanceOf / isOperator /
///         supportsInterface(0x01ffc9a7) answer live read-only calls.
interface IERC7984 {
    /// @notice Encrypted balance handle of `account` (ACL: the account).
    function confidentialBalanceOf(address account) external view returns (euint64);

    /// @notice Move an encrypted `amount` from `from` to `to`.
    /// @dev Caller must be `from` or an operator of `from` (see setOperator),
    ///      and the amount handle must be ACL-allowed to the token contract.
    ///      ERC-7984 semantics: if the balance is insufficient the transfer
    ///      moves only what is available instead of reverting, and the
    ///      actually-transferred encrypted amount is returned.
    /// @return transferred Encrypted amount actually moved.
    function confidentialTransferFrom(address from, address to, euint64 amount)
        external
        returns (euint64 transferred);

    /// @notice Authorize `operator` to move the caller's confidential balance
    ///         until `until` (unix timestamp). The bidder must set the
    ///         launchpad as operator before claim() can settle payment.
    function setOperator(address operator, uint48 until) external;

    /// @notice True while `operator` is authorized for `holder`.
    function isOperator(address holder, address operator) external view returns (bool);
}
