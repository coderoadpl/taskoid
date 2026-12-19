import type { ReadResult, WriteResult } from './http.js';

export interface AuthSessionResult {
  token: string | null;
  twoFactorRedirect: boolean;
}

/**
 * A social identity provider the app can offer (FR-26).
 *
 * @public
 */
export type SocialProvider = 'google';

export interface SocialSignInInput {
  provider: SocialProvider;
  /** Where the provider returns the user after consent; defaults to the app root. */
  callbackURL?: string;
}

/** @public */
export interface SocialSignInResult {
  /** The provider authorization URL the client redirects to, or null on failure. */
  url: string | null;
}

export interface UpstreamSignInInput {
  callbackURL: string;
}

/** @public */
export interface UpstreamSignInResult {
  url: string;
}

export interface MagicLinkRequest {
  email: string;
  /** Where the verified link lands the user; defaults to the app root. */
  callbackURL?: string;
}

/** @public */
export interface VerificationEmailRequest {
  email: string;
  /** Where the confirmation link lands the user; defaults to the app root. */
  callbackURL?: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions: boolean;
}

/** @public */
export interface PasswordResetRequest {
  email: string;
  /**
   * Where the emailed link lands the user — the app's reset form, which the
   * provider's callback reaches with the token on the query string. Required:
   * the callback refuses a link that carries nowhere to land.
   */
  redirectTo: string;
}

/** @public */
export interface PasswordResetCompletion {
  /** The token the emailed link handed to the reset form. */
  token: string;
  newPassword: string;
}

/** @public */
export interface TwoFactorEnableResult {
  /** otpauth:// URI for an authenticator app (rendered as a QR by the UI). */
  totpURI: string;
  backupCodes: string[];
}

/** A registered passkey as the management UI lists it (US-028a). */
export interface PasskeyInfo {
  /** Stable id used as the remove handle. */
  id: string;
  /** User-chosen label; empty when the browser supplied no name. */
  name: string;
  /** ISO 8601 creation timestamp for display. */
  createdAt: string;
}

/**
 * Client-side auth port. Web (and future mobile/Electron/CLI) programs against
 * this interface; the Better Auth client adapter implements it. It is the
 * EXCLUSIVE surface for provider auth methods (US-028a) — magic link, social,
 * and TOTP 2FA — so no client ever names a provider route or SDK directly.
 * Session state itself is read through the API (`/api/me`), not through here.
 * Auth side effects are commands, so every method returns a write-tagged result.
 */
export interface AuthClientPort {
  signUp(input: { name: string; email: string; password: string }): Promise<WriteResult<AuthSessionResult>>;
  signIn(input: { email: string; password: string }): Promise<WriteResult<AuthSessionResult>>;
  signOut(): Promise<WriteResult<void>>;
  changePassword(input: ChangePasswordInput): Promise<WriteResult<void>>;
  /** US-026: request a passwordless magic link; no real delivery in dev. */
  requestMagicLink(input: MagicLinkRequest): Promise<WriteResult<void>>;
  /**
   * Re-send the confirmation link for an unverified address (soft verification).
   * The provider answers the same way for an already-verified address, so this is
   * no more of an account oracle than the password-reset request is.
   */
  sendVerificationEmail(input: VerificationEmailRequest): Promise<WriteResult<void>>;
  /**
   * Email a password-reset link. The provider answers identically whether or not
   * the address has an account, so no caller can turn this into an account
   * oracle — the always-success UX on top of it is honest, not a pretence.
   */
  requestPasswordReset(input: PasswordResetRequest): Promise<WriteResult<void>>;
  /** Set a new password with the token the emailed reset link carried. */
  resetPassword(input: PasswordResetCompletion): Promise<WriteResult<void>>;
  /** FR-26: begin a social sign-in, yielding the provider authorization URL. */
  signInSocial(input: SocialSignInInput): Promise<WriteResult<SocialSignInResult>>;
  /** ADR-0022: begin the Together sign-in, yielding the issuer authorization URL. */
  signInUpstream(input: UpstreamSignInInput): Promise<WriteResult<UpstreamSignInResult>>;
  /** US-028a: turn on TOTP 2FA, returning the enrolment URI + backup codes. */
  enableTwoFactor(input: { password: string }): Promise<WriteResult<TwoFactorEnableResult>>;
  /** US-028a: confirm enrolment (or step-up) with a code from the authenticator. */
  verifyTotp(input: { code: string }): Promise<WriteResult<AuthSessionResult>>;
  verifyBackupCode(input: { code: string }): Promise<WriteResult<AuthSessionResult>>;
  /** US-028a: turn off TOTP 2FA (re-auth with the account password). */
  disableTwoFactor(input: { password: string }): Promise<WriteResult<void>>;
  /** US-028a: register a new passkey (WebAuthn ceremony) under a display name. */
  registerPasskey(input: { name: string; password: string }): Promise<WriteResult<void>>;
  /**
   * US-028a: the caller's registered passkeys for the management UI. A read, not
   * a command — the one AuthClientPort method carrying a read tag, since this
   * roster lives on the provider's surface, not the contract API like `/api/me`.
   */
  listPasskeys(): Promise<ReadResult<PasskeyInfo[]>>;
  /** US-028a: remove a registered passkey by id. */
  removePasskey(input: { id: string; password: string }): Promise<WriteResult<void>>;
  /** US-028a: sign in with a registered passkey (WebAuthn assertion). */
  signInPasskey(input?: { callbackURL?: string }): Promise<WriteResult<AuthSessionResult>>;
}
