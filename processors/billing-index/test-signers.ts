/**
 * Test helpers: real Renown signers over in-memory keys, and actions signed
 * for a document exactly as billing-api and the reactor sign them.
 * For tests only; never imported by production code.
 */
import {
  MemoryKeyStorage,
  RenownCryptoBuilder,
  RenownCryptoSigner,
} from "@renown/sdk/node";
import {
  actionSignerIdentity,
  actionSigningTarget,
  type Action,
} from "document-model";

/** A signer over a fresh in-memory P-256 key. */
export async function makeSigner(appName: string): Promise<RenownCryptoSigner> {
  const crypto = await new RenownCryptoBuilder()
    .withKeyPairStorage(new MemoryKeyStorage())
    .build();
  return new RenownCryptoSigner(crypto, appName);
}

/** `action` with a v2 signature by `signer` for `documentId` on `branch`. */
export async function signFor<A extends Action>(
  action: A,
  documentId: string,
  signer: RenownCryptoSigner,
  branch = "main",
): Promise<A> {
  const signature = await signer.signAction(
    action,
    actionSigningTarget(action, documentId, branch),
  );
  return {
    ...action,
    context: {
      ...action.context,
      signer: { ...actionSignerIdentity(signer), signatures: [signature] },
    },
  };
}

/** `action` with a pre-v2 (legacy) tuple by `signer`, which binds no document. */
export async function signLegacy<A extends Action>(
  action: A,
  signer: RenownCryptoSigner,
): Promise<A> {
  const signature = await signer.signActionLegacy(action);
  return {
    ...action,
    context: {
      ...action.context,
      signer: { ...actionSignerIdentity(signer), signatures: [signature] },
    },
  };
}
