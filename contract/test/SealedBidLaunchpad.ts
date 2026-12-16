import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

// SealedBid Launchpad full-flow tests against the FHEVM mock from
// @fhevm/hardhat-plugin-v3. Bid amount AND price are encrypted under one
// input proof (fhevm.client.encryptValues batches both values); only the
// aggregate totalDemand is publicly decrypted, and each bidder user-decrypts
// only their own allocation/payment (fhevm.helpers.decryptUint64).

void describe('SealedBidLaunchpad', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const [seller, bob, carol] = await viem.getWalletClients();

  type Launchpad = Awaited<ReturnType<typeof viem.deployContract<'SealedBidLaunchpad'>>>;
  type Wallet = typeof seller;

  async function deploy(): Promise<Launchpad> {
    return viem.deployContract('SealedBidLaunchpad');
  }

  async function createSale(
    launchpad: Launchpad,
    supply: bigint,
    reservePrice: bigint,
  ): Promise<bigint> {
    await launchpad.write.createSale(['Sealed Token', 'SEAL', supply, reservePrice, 3600n], {
      account: seller.account,
    });
    return launchpad.read.saleCount();
  }

  async function placeBid(
    launchpad: Launchpad,
    saleId: bigint,
    wallet: Wallet,
    amount: bigint,
    price: bigint,
  ) {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: amount },
        { type: 'euint64', value: price },
      ],
      contractAddress: launchpad.address,
      userAddress: wallet.account.address,
    });
    await launchpad.write.placeBid(
      [saleId, encryptedValues[0] as `0x${string}`, encryptedValues[1] as `0x${string}`, inputProof],
      { account: wallet.account },
    );
  }

  /** Close, public-decrypt the aggregate demand, finalize. Returns demand. */
  async function closeAndFinalize(launchpad: Launchpad, saleId: bigint): Promise<bigint> {
    await launchpad.write.closeSale([saleId], { account: seller.account });
    const handle = (await launchpad.read.getTotalDemandHandle([saleId])) as `0x${string}`;
    const { clearValue, checkSignaturesArgs } =
      await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handle });
    await launchpad.write.finalizeSale(
      [saleId, clearValue, checkSignaturesArgs.decryptionProof],
      { account: seller.account },
    );
    return clearValue;
  }

  /** Compute a bidder's allocation and user-decrypt it as that bidder. */
  async function allocationOf(
    launchpad: Launchpad,
    saleId: bigint,
    wallet: Wallet,
  ): Promise<{ allocation: bigint; payment: bigint }> {
    await launchpad.write.computeAllocation([saleId, wallet.account.address], {
      account: seller.account,
    });
    const [, , allocationHandle, paymentHandle] = await launchpad.read.getBidHandles([
      saleId,
      wallet.account.address,
    ]);
    const allocation = await fhevm.helpers.decryptUint64({
      euint64: allocationHandle as `0x${string}`,
      contractAddress: launchpad.address,
      userAddress: wallet.account.address,
    });
    const payment = await fhevm.helpers.decryptUint64({
      euint64: paymentHandle as `0x${string}`,
      contractAddress: launchpad.address,
      userAddress: wallet.account.address,
    });
    return { allocation, payment };
  }

  void it('undersubscribed: bids at/above reserve fill in full', async function () {
    const launchpad = await deploy();
    const saleId = await createSale(launchpad, 1000n, 10n);

    await placeBid(launchpad, saleId, bob, 100n, 20n);
    await placeBid(launchpad, saleId, carol, 50n, 10n); // exactly at reserve

    const [, , , , , , state, bidCount] = await launchpad.read.getSale([saleId]);
    assert.equal(state, 0); // open
    assert.equal(bidCount, 2n);
    assert.deepEqual(
      (await launchpad.read.getBidders([saleId])).map((a) => a.toLowerCase()),
      [bob.account.address.toLowerCase(), carol.account.address.toLowerCase()],
    );

    assert.equal(await closeAndFinalize(launchpad, saleId), 150n);

    const bobResult = await allocationOf(launchpad, saleId, bob);
    assert.equal(bobResult.allocation, 100n);
    assert.equal(bobResult.payment, 1000n); // 100 * reserve 10

    const carolResult = await allocationOf(launchpad, saleId, carol);
    assert.equal(carolResult.allocation, 50n);
    assert.equal(carolResult.payment, 500n);

    // Carol cannot user-decrypt Bob's allocation handle.
    const [, , bobAllocationHandle] = await launchpad.read.getBidHandles([
      saleId,
      bob.account.address,
    ]);
    await assert.rejects(
      fhevm.helpers.decryptUint64({
        euint64: bobAllocationHandle as `0x${string}`,
        contractAddress: launchpad.address,
        userAddress: carol.account.address,
      }),
    );

    await launchpad.write.claim([saleId], { account: bob.account });
    await launchpad.write.claim([saleId], { account: carol.account });
    const [, , , , , , claimed] = await launchpad.read.getBidHandles([
      saleId,
      bob.account.address,
    ]);
    assert.equal(claimed, true);
  });

  void it('oversubscribed: pro-rata allocation', async function () {
    const launchpad = await deploy();
    const saleId = await createSale(launchpad, 100n, 5n);

    await placeBid(launchpad, saleId, bob, 100n, 10n);
    await placeBid(launchpad, saleId, carol, 100n, 10n);

    assert.equal(await closeAndFinalize(launchpad, saleId), 200n);

    const bobResult = await allocationOf(launchpad, saleId, bob);
    assert.equal(bobResult.allocation, 50n); // 100 * 100 / 200
    assert.equal(bobResult.payment, 250n); // 50 * reserve 5

    const carolResult = await allocationOf(launchpad, saleId, carol);
    assert.equal(carolResult.allocation, 50n);
    assert.equal(carolResult.payment, 250n);
  });

  void it('bid below reserve gets zero allocation, others unaffected', async function () {
    const launchpad = await deploy();
    const saleId = await createSale(launchpad, 100n, 10n);

    await placeBid(launchpad, saleId, bob, 100n, 5n); // below reserve
    await placeBid(launchpad, saleId, carol, 40n, 10n);

    // Only Carol's bid counts toward demand.
    assert.equal(await closeAndFinalize(launchpad, saleId), 40n);

    const bobResult = await allocationOf(launchpad, saleId, bob);
    assert.equal(bobResult.allocation, 0n);
    assert.equal(bobResult.payment, 0n);

    const carolResult = await allocationOf(launchpad, saleId, carol);
    assert.equal(carolResult.allocation, 40n);
    assert.equal(carolResult.payment, 400n);
  });

  void it('rejects a second bid from the same address', async function () {
    const launchpad = await deploy();
    const saleId = await createSale(launchpad, 100n, 10n);

    await placeBid(launchpad, saleId, bob, 10n, 10n);
    await assert.rejects(placeBid(launchpad, saleId, bob, 20n, 10n));
  });

  void it('rejects claim before allocation and double claim', async function () {
    const launchpad = await deploy();
    const saleId = await createSale(launchpad, 100n, 10n);

    await placeBid(launchpad, saleId, bob, 10n, 10n);

    // Sale still open, allocation not computed.
    await assert.rejects(launchpad.write.claim([saleId], { account: bob.account }));

    assert.equal(await closeAndFinalize(launchpad, saleId), 10n);

    // Resolved but allocation not yet computed for Bob.
    await assert.rejects(launchpad.write.claim([saleId], { account: bob.account }));

    await allocationOf(launchpad, saleId, bob);
    await launchpad.write.claim([saleId], { account: bob.account });
    await assert.rejects(launchpad.write.claim([saleId], { account: bob.account }));

    // Allocation cannot be computed twice either.
    await assert.rejects(
      launchpad.write.computeAllocation([saleId, bob.account.address], {
        account: seller.account,
      }),
    );
  });
});
