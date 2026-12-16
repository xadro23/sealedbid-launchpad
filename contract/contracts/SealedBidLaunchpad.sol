// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title SealedBid Launchpad — confidential fixed-price token sale (Zama FHEVM)
/// @notice A seller opens a sale with a public supply and reserve price.
///         Bidders submit BOTH amount and price encrypted; nobody — not the
///         seller, not other bidders, not observers — can see any individual
///         bid while the sale runs. A bid is effective only if its encrypted
///         price meets the reserve price, decided purely with FHE comparison
///         and select, so a below-reserve bid silently counts as zero instead
///         of reverting and leaking information.
/// @dev Privacy design:
///      - Bid amount/price handles are ACL-allowed only to this contract and
///        to the bidder who placed them.
///      - The ONLY value ever made publicly decryptable is the aggregate
///        totalDemand, and only after the sale closes. finalizeSale trusts
///        the claimed cleartext only after FHE.checkSignatures verifies the
///        KMS decryption proof against the stored handle.
///      - Allocations are computed on ciphertext (full fill when demand fits
///        supply, pro-rata otherwise) and each allocation/payment handle is
///        ACL-allowed only to this contract and its bidder.
///      - Amount, price, supply and reserve price are capped at 1,000,000 so
///        every intermediate (amount * supply, allocation * reservePrice)
///        stays far inside uint64 and cannot overflow.
///      Runs on BNB Smart Chain testnet (chain 97) and local Hardhat (31337)
///      via ZamaBscConfig.
contract SealedBidLaunchpad is ZamaBscConfig {
    uint8 public constant STATE_OPEN = 0;
    uint8 public constant STATE_CLOSED = 1;
    uint8 public constant STATE_RESOLVED = 2;

    uint64 public constant MAX_VALUE = 1_000_000;

    struct Sale {
        address seller;
        string tokenName;
        string tokenSymbol;
        uint64 supply;
        uint64 reservePrice;
        uint64 deadline;
        uint8 state;
        uint64 bidCount;
        euint64 totalDemand;
        uint64 totalDemandClear;
        address[] bidders;
    }

    struct Bid {
        euint64 amount; // capped bid amount, ACL: contract + bidder
        euint64 price; // capped bid price, ACL: contract + bidder
        euint64 effective; // amount if price >= reserve, else 0; ACL: contract only
        euint64 allocation; // ACL: contract + bidder, set by computeAllocation
        euint64 payment; // allocation * reservePrice, ACL: contract + bidder
        bool exists;
        bool allocationComputed;
        bool claimed;
    }

    mapping(uint256 => Sale) private _sales;
    mapping(uint256 => mapping(address => Bid)) private _bids;
    uint256 private _saleCount;

    event SaleCreated(
        uint256 indexed saleId,
        address indexed seller,
        string tokenName,
        string tokenSymbol,
        uint64 supply,
        uint64 reservePrice,
        uint64 deadline
    );
    /// @dev Deliberately carries no amount or price — bids stay sealed.
    event BidPlaced(uint256 indexed saleId, address indexed bidder);
    event SaleClosed(uint256 indexed saleId, bytes32 totalDemandHandle);
    event SaleFinalized(uint256 indexed saleId, uint64 totalDemandClear);
    event AllocationComputed(uint256 indexed saleId, address indexed bidder);
    event Claimed(uint256 indexed saleId, address indexed bidder);

    error SaleNotFound(uint256 saleId);
    error WrongState(uint256 saleId, uint8 state);
    error InvalidSupply(uint64 supply);
    error InvalidReservePrice(uint64 reservePrice);
    error InvalidDuration(uint64 durationSeconds);
    error SaleEnded(uint256 saleId, uint64 deadline);
    error AlreadyBid(uint256 saleId, address bidder);
    error NoBid(uint256 saleId, address bidder);
    error AllocationAlreadyComputed(uint256 saleId, address bidder);
    error AllocationNotComputed(uint256 saleId, address bidder);
    error AlreadyClaimed(uint256 saleId, address bidder);
    error NotSellerOrTooEarly(uint256 saleId, address caller);

    modifier saleExists(uint256 saleId) {
        if (saleId == 0 || saleId > _saleCount) revert SaleNotFound(saleId);
        _;
    }

    /// @notice Create a fixed-price sealed-bid sale. Sale ids start at 1.
    /// @param supply Total tokens for sale (1..1,000,000).
    /// @param reservePrice Minimum acceptable bid price (1..1,000,000); every
    ///        filled token is paid at this price.
    /// @param durationSeconds Seconds until the bidding deadline.
    function createSale(
        string calldata tokenName,
        string calldata tokenSymbol,
        uint64 supply,
        uint64 reservePrice,
        uint64 durationSeconds
    ) external returns (uint256 saleId) {
        if (supply == 0 || supply > MAX_VALUE) revert InvalidSupply(supply);
        if (reservePrice == 0 || reservePrice > MAX_VALUE) revert InvalidReservePrice(reservePrice);
        if (durationSeconds == 0) revert InvalidDuration(durationSeconds);

        saleId = ++_saleCount;
        Sale storage s = _sales[saleId];
        s.seller = msg.sender;
        s.tokenName = tokenName;
        s.tokenSymbol = tokenSymbol;
        s.supply = supply;
        s.reservePrice = reservePrice;
        s.deadline = uint64(block.timestamp) + durationSeconds;
        s.state = STATE_OPEN;

        s.totalDemand = FHE.asEuint64(0);
        FHE.allowThis(s.totalDemand);

        emit SaleCreated(saleId, msg.sender, tokenName, tokenSymbol, supply, reservePrice, s.deadline);
    }

    /// @notice Place a sealed bid: amount and price both encrypted under one
    ///         input proof. One bid per address per sale.
    /// @dev Amount and price are capped at MAX_VALUE with FHE.min. The bid is
    ///      effective only when the encrypted price meets the reserve price;
    ///      otherwise it contributes zero to totalDemand. Nothing about the
    ///      bid is revealed — the transaction succeeds identically either way.
    function placeBid(uint256 saleId, externalEuint64 encAmount, externalEuint64 encPrice, bytes calldata inputProof)
        external
        saleExists(saleId)
    {
        Sale storage s = _sales[saleId];
        if (s.state != STATE_OPEN) revert WrongState(saleId, s.state);
        if (block.timestamp >= s.deadline) revert SaleEnded(saleId, s.deadline);

        Bid storage b = _bids[saleId][msg.sender];
        if (b.exists) revert AlreadyBid(saleId, msg.sender);

        euint64 amount = FHE.min(FHE.fromExternal(encAmount, inputProof), MAX_VALUE);
        euint64 price = FHE.min(FHE.fromExternal(encPrice, inputProof), MAX_VALUE);

        ebool meetsReserve = FHE.ge(price, s.reservePrice);
        euint64 effective = FHE.select(meetsReserve, amount, FHE.asEuint64(0));

        FHE.allowThis(amount);
        FHE.allow(amount, msg.sender);
        FHE.allowThis(price);
        FHE.allow(price, msg.sender);
        FHE.allowThis(effective);

        s.totalDemand = FHE.add(s.totalDemand, effective);
        FHE.allowThis(s.totalDemand);

        b.amount = amount;
        b.price = price;
        b.effective = effective;
        b.exists = true;
        s.bidCount += 1;
        s.bidders.push(msg.sender);

        emit BidPlaced(saleId, msg.sender);
    }

    /// @notice Close bidding. The seller may close at any time; anyone may
    ///         close once the deadline has passed.
    /// @dev Only the aggregate totalDemand becomes publicly decryptable —
    ///      individual bids stay sealed forever.
    function closeSale(uint256 saleId) external saleExists(saleId) {
        Sale storage s = _sales[saleId];
        if (s.state != STATE_OPEN) revert WrongState(saleId, s.state);
        if (msg.sender != s.seller && block.timestamp < s.deadline) {
            revert NotSellerOrTooEarly(saleId, msg.sender);
        }

        s.state = STATE_CLOSED;
        FHE.makePubliclyDecryptable(s.totalDemand);

        emit SaleClosed(saleId, FHE.toBytes32(s.totalDemand));
    }

    /// @notice Finalize a closed sale with the publicly decrypted totalDemand
    ///         and its KMS decryption proof. Anyone may call this.
    /// @dev The claimed cleartext is only stored after FHE.checkSignatures
    ///      verifies it against the stored totalDemand handle.
    function finalizeSale(uint256 saleId, uint64 totalDemandClear, bytes calldata decryptionProof)
        external
        saleExists(saleId)
    {
        Sale storage s = _sales[saleId];
        if (s.state != STATE_CLOSED) revert WrongState(saleId, s.state);

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(s.totalDemand);
        // Cleartext type must match the encrypted type exactly (euint64 -> uint64).
        FHE.checkSignatures(handles, abi.encode(totalDemandClear), decryptionProof);

        s.totalDemandClear = totalDemandClear;
        s.state = STATE_RESOLVED;

        emit SaleFinalized(saleId, totalDemandClear);
    }

    /// @notice Compute one bidder's allocation on ciphertext. Anyone may call
    ///         this after the sale is resolved, once per bidder.
    /// @dev Full fill when totalDemand fits supply; otherwise pro-rata
    ///      floor(effective * supply / totalDemand), never above the bid.
    ///      Payment is allocation * reservePrice. Both handles are
    ///      ACL-allowed only to this contract and the bidder.
    function computeAllocation(uint256 saleId, address bidder) external saleExists(saleId) {
        Sale storage s = _sales[saleId];
        if (s.state != STATE_RESOLVED) revert WrongState(saleId, s.state);

        Bid storage b = _bids[saleId][bidder];
        if (!b.exists) revert NoBid(saleId, bidder);
        if (b.allocationComputed) revert AllocationAlreadyComputed(saleId, bidder);

        euint64 allocation;
        if (s.totalDemandClear <= s.supply) {
            allocation = b.effective;
        } else {
            euint64 proRata = FHE.div(FHE.mul(b.effective, s.supply), s.totalDemandClear);
            allocation = FHE.min(b.effective, proRata);
        }
        euint64 payment = FHE.mul(allocation, s.reservePrice);

        FHE.allowThis(allocation);
        FHE.allow(allocation, bidder);
        FHE.allowThis(payment);
        FHE.allow(payment, bidder);

        b.allocation = allocation;
        b.payment = payment;
        b.allocationComputed = true;

        emit AllocationComputed(saleId, bidder);
    }

    /// @notice Claim the computed allocation. Once per bidder.
    /// @dev Settlement record only: the bidder's allocation and payment
    ///      handles (decryptable solely by the bidder) are the claim receipt.
    function claim(uint256 saleId) external saleExists(saleId) {
        Bid storage b = _bids[saleId][msg.sender];
        if (!b.exists) revert NoBid(saleId, msg.sender);
        if (!b.allocationComputed) revert AllocationNotComputed(saleId, msg.sender);
        if (b.claimed) revert AlreadyClaimed(saleId, msg.sender);

        b.claimed = true;

        emit Claimed(saleId, msg.sender);
    }

    function saleCount() external view returns (uint256) {
        return _saleCount;
    }

    /// @notice Public sale terms. state: 0 Open, 1 Closed, 2 Resolved.
    ///         totalDemandClear is 0 until the sale is finalized.
    function getSale(uint256 saleId)
        external
        view
        saleExists(saleId)
        returns (
            address seller,
            string memory tokenName,
            string memory tokenSymbol,
            uint64 supply,
            uint64 reservePrice,
            uint64 deadline,
            uint8 state,
            uint64 bidCount,
            uint64 totalDemandClear
        )
    {
        Sale storage s = _sales[saleId];
        return (
            s.seller,
            s.tokenName,
            s.tokenSymbol,
            s.supply,
            s.reservePrice,
            s.deadline,
            s.state,
            s.bidCount,
            s.totalDemandClear
        );
    }

    /// @notice A bidder's encrypted handles. amount/price are decryptable only
    ///         by the bidder; allocation/payment only by the bidder once
    ///         computed (bytes32(0) before that, and for non-bidders).
    function getBidHandles(uint256 saleId, address bidder)
        external
        view
        saleExists(saleId)
        returns (
            bytes32 amount,
            bytes32 price,
            bytes32 allocation,
            bytes32 payment,
            bool exists,
            bool allocationComputed,
            bool claimed
        )
    {
        Bid storage b = _bids[saleId][bidder];
        return (
            FHE.toBytes32(b.amount),
            FHE.toBytes32(b.price),
            FHE.toBytes32(b.allocation),
            FHE.toBytes32(b.payment),
            b.exists,
            b.allocationComputed,
            b.claimed
        );
    }

    /// @notice Handle of the aggregate encrypted demand. Publicly decryptable
    ///         only after closeSale; feed it to the relayer SDK publicDecrypt,
    ///         then call finalizeSale with the proof.
    function getTotalDemandHandle(uint256 saleId) external view saleExists(saleId) returns (bytes32) {
        return FHE.toBytes32(_sales[saleId].totalDemand);
    }

    function getBidders(uint256 saleId) external view saleExists(saleId) returns (address[] memory) {
        return _sales[saleId].bidders;
    }
}
