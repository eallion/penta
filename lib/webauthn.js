import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import {
  createPasskey,
  createWebAuthnChallenge,
  deleteWebAuthnChallenge,
  getPasskeyByCredentialId,
  getPasskeysByUser,
  getWebAuthnChallenge,
  getUserById,
  updatePasskeyUsage,
} from './accounts.js';
import { getPublicOrigin } from './http.js';

export function getRpConfig(c) {
  const origin = getPublicOrigin(c);
  return { origin, rpID: new URL(origin).hostname };
}

export function sanitizePasskey(passkey) {
  return {
    id: passkey.id,
    name: passkey.name,
    createdAt: passkey.created_at,
    lastUsedAt: passkey.last_used_at || null,
    transports: Array.isArray(passkey.transports) ? passkey.transports : [],
  };
}

export async function createRegistrationOptions(db, c, user, passkeys) {
  const { rpID } = getRpConfig(c);
  const options = await generateRegistrationOptions({
    rpName: 'Penta Gallery',
    rpID,
    userName: user.username,
    userID: new TextEncoder().encode(user.id),
    userDisplayName: user.username,
    attestationType: 'none',
    excludeCredentials: passkeys.map((passkey) => ({
      id: passkey.credential_id,
      transports: Array.isArray(passkey.transports) ? passkey.transports : undefined,
    })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
  });
  const challengeId = await createWebAuthnChallenge(db, {
    userId: user.id,
    challenge: options.challenge,
    type: 'registration',
  });
  return { ...options, challengeId };
}

export async function verifyRegistration(db, c, user, challengeId, response, name) {
  const challenge = await getWebAuthnChallenge(db, challengeId);
  if (!challenge || challenge.type !== 'registration' || challenge.user_id !== user.id) {
    throw new Error('registration challenge expired');
  }
  const { rpID, origin } = getRpConfig(c);
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
  } catch {
    throw new Error('passkey verification failed');
  }
  await deleteWebAuthnChallenge(db, challengeId);
  if (!verification.verified || !verification.registrationInfo) {
    throw new Error('passkey verification failed');
  }
  const { credential } = verification.registrationInfo;
  return createPasskey(db, {
    userId: user.id,
    credentialId: credential.id,
    publicKey: isoBase64URL.fromBuffer(credential.publicKey),
    counter: credential.counter,
    transports: credential.transports || null,
    name,
  });
}

export async function createAuthenticationOptions(db, c, user = null) {
  const { rpID } = getRpConfig(c);
  let allowCredentials;
  if (user) {
    const passkeys = await getPasskeysByUser(db, user.id);
    allowCredentials = passkeys.map((passkey) => ({
      id: passkey.credential_id,
      transports: Array.isArray(passkey.transports) ? passkey.transports : undefined,
    }));
  }
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials,
    userVerification: 'preferred',
  });
  const challengeId = await createWebAuthnChallenge(db, {
    userId: user?.id || null,
    challenge: options.challenge,
    type: 'authentication',
  });
  return { ...options, challengeId };
}

export async function verifyAuthentication(db, c, challengeId, response) {
  const challenge = await getWebAuthnChallenge(db, challengeId);
  if (!challenge || challenge.type !== 'authentication') {
    throw new Error('passkey challenge expired');
  }
  const credentialId = response?.id;
  if (!credentialId) throw new Error('passkey verification failed');
  const passkey = await getPasskeyByCredentialId(db, credentialId);
  if (!passkey) throw new Error('passkey verification failed');
  if (challenge.user_id && challenge.user_id !== passkey.user_id) {
    throw new Error('passkey verification failed');
  }
  const user = await getUserById(db, passkey.user_id);
  if (!user) throw new Error('passkey verification failed');
  const { rpID, origin } = getRpConfig(c);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: {
        id: passkey.credential_id,
        publicKey: isoBase64URL.toBuffer(passkey.public_key),
        counter: Number(passkey.counter) || 0,
        transports: Array.isArray(passkey.transports) ? passkey.transports : undefined,
      },
      requireUserVerification: true,
    });
  } catch {
    throw new Error('passkey verification failed');
  }
  await deleteWebAuthnChallenge(db, challengeId);
  if (!verification.verified) throw new Error('passkey verification failed');
  await updatePasskeyUsage(db, passkey.id, verification.authenticationInfo.newCounter);
  return user;
}
