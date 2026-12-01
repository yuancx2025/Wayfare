import { useSignIn, useSignUp } from "@clerk/expo";
import { describeAuthError, type AuthFormError } from "./errors";

type SignIn = ReturnType<typeof useSignIn>["signIn"];

/**
 * Why the code screen is open:
 * - signup: confirm the email of a new account.
 * - reset: confirm a password reset.
 * - signin: finish password sign-in when Clerk asks for an email code.
 */
export type CodePurpose = "signup" | "reset" | "signin";

/** The next step after a successful call; errors are returned instead of thrown. */
export type AuthStep =
  | { kind: "signed-in" }
  | { kind: "new-password" }
  | { kind: "error"; error: AuthFormError };

type PasswordSignInStep = AuthStep | { kind: "email-code" };

const fail = (error: unknown): AuthStep => ({ kind: "error", error: describeAuthError(error) });

const UNFINISHED: AuthStep = {
  kind: "error",
  error: { field: "form", message: "We couldn't finish signing you in. Please try again." },
};

function needsSecondFactor(signIn: SignIn): boolean {
  // Clerk can report Device Trust as needs_second_factor on instances using its older status.
  return signIn.status === "needs_client_trust" || signIn.status === "needs_second_factor";
}

function canSendSignInEmailCode(signIn: SignIn): boolean {
  return needsSecondFactor(signIn) && !!signIn.supportedSecondFactors?.some((factor) => factor.strategy === "email_code");
}

async function finalizeSignIn(signIn: SignIn): Promise<AuthStep> {
  if (signIn.status !== "complete") return UNFINISHED;
  const { error } = await signIn.finalize();
  return error ? fail(error) : { kind: "signed-in" };
}

export async function continueSignIn(signIn: SignIn): Promise<PasswordSignInStep> {
  if (canSendSignInEmailCode(signIn)) {
    const { error } = await signIn.mfa.sendEmailCode();
    return error ? fail(error) : { kind: "email-code" };
  }
  if (needsSecondFactor(signIn)) {
    return { kind: "error", error: { field: "form", message: "This sign-in requires a verification method Wayfare doesn’t support. Try another sign-in method." } };
  }
  return finalizeSignIn(signIn);
}

/** Verify and resend actions for the shared six-digit code screen. */
export function useEmailCode(purpose: CodePurpose) {
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();

  const verify = async (code: string): Promise<AuthStep> => {
    if (purpose === "signup") {
      const { error } = await signUp.verifications.verifyEmailCode({ code });
      if (error) return fail(error);
      if (signUp.status !== "complete") return UNFINISHED;
      const { error: finalizeError } = await signUp.finalize();
      return finalizeError ? fail(finalizeError) : { kind: "signed-in" };
    }

    if (purpose === "signin") {
      if (!canSendSignInEmailCode(signIn)) return UNFINISHED;
      const { error } = await signIn.mfa.verifyEmailCode({ code });
      return error ? fail(error) : finalizeSignIn(signIn);
    }

    // A correct reset code moves the attempt to "needs_new_password".
    const { error } = await signIn.resetPasswordEmailCode.verifyCode({ code });
    if (error) return fail(error);
    return signIn.status === "needs_new_password" ? { kind: "new-password" } : UNFINISHED;
  };

  /** Returns an error to show, or null when a new code was sent. */
  const resend = async (): Promise<AuthFormError | null> => {
    if (purpose === "signin") {
      if (!canSendSignInEmailCode(signIn)) {
        return { field: "form", message: "Go back and sign in again to request a code." };
      }
      const { error } = await signIn.mfa.sendEmailCode();
      return error ? describeAuthError(error) : null;
    }
    const { error } =
      purpose === "signup"
        ? await signUp.verifications.sendEmailCode()
        : await signIn.resetPasswordEmailCode.sendCode();
    return error ? describeAuthError(error) : null;
  };

  return { verify, resend };
}
