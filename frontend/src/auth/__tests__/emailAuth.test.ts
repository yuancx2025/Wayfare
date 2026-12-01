import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, createElement } from "react";
import { create } from "react-test-renderer";
import { useSignIn } from "@clerk/expo";
import { continueSignIn, useEmailCode } from "../emailAuth";

// Hoisted above the imports, so loading emailAuth does not load the real Clerk SDK.
jest.mock("@clerk/expo", () => ({ useSignIn: jest.fn(), useSignUp: () => ({}) }));

/** Only the fields continueSignIn reads. */
function attempt(status: string) {
  return {
    status,
    finalize: jest.fn(async (): Promise<{ error: unknown }> => ({ error: null })),
    supportedSecondFactors: [{ strategy: "email_code" }],
    mfa: {
      sendEmailCode: jest.fn(async () => ({ error: null })),
      verifyEmailCode: jest.fn(async (_params: { code: string }): Promise<{ error: unknown }> => ({ error: null })),
    },
  };
}

describe("continueSignIn", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("a completed password sign-in activates the session and stops there", async () => {
    const signIn = attempt("complete");
    await expect(continueSignIn(signIn as never)).resolves.toEqual({ kind: "signed-in" });
    expect(signIn.finalize).toHaveBeenCalledTimes(1);
    expect(signIn.mfa.sendEmailCode).not.toHaveBeenCalled();
  });

  test.each(["needs_client_trust", "needs_second_factor"])("offers email verification for %s", async (status) => {
    const signIn = attempt(status);
    await expect(continueSignIn(signIn as never)).resolves.toEqual({ kind: "email-code" });
    expect(signIn.mfa.sendEmailCode).toHaveBeenCalledTimes(1);
    expect(signIn.finalize).not.toHaveBeenCalled();
  });

  test("does not send an email code when Clerk only offers another factor", async () => {
    const signIn = attempt("needs_second_factor");
    signIn.supportedSecondFactors = [{ strategy: "totp" }];
    await expect(continueSignIn(signIn as never)).resolves.toMatchObject({ kind: "error" });
    expect(signIn.mfa.sendEmailCode).not.toHaveBeenCalled();
    expect(signIn.finalize).not.toHaveBeenCalled();
  });

  test("a failed session activation is reported instead of treated as signed in", async () => {
    const signIn = attempt("complete");
    signIn.finalize.mockResolvedValueOnce({ error: { errors: [{ code: "too_many_requests", message: "Slow down" }] } });
    await expect(continueSignIn(signIn as never)).resolves.toMatchObject({
      kind: "error",
      error: { field: "form" },
    });
  });
});

test("verifies the new-device code before activating the session", async () => {
  const signIn = attempt("needs_client_trust");
  signIn.mfa.verifyEmailCode
    .mockResolvedValueOnce({ error: { errors: [{ code: "form_code_incorrect" }] } })
    .mockImplementationOnce(async () => {
      signIn.status = "complete";
      return { error: null };
    });
  jest.mocked(useSignIn).mockReturnValue({ signIn } as never);
  let handlers!: ReturnType<typeof useEmailCode>;
  function Probe() {
    handlers = useEmailCode("signin");
    return null;
  }
  const root = await act(async () => create(createElement(Probe)));

  await expect(handlers.resend()).resolves.toBeNull();
  expect(signIn.mfa.sendEmailCode).toHaveBeenCalledTimes(1);
  await expect(handlers.verify("000000")).resolves.toMatchObject({ kind: "error", error: { field: "code" } });
  expect(signIn.finalize).not.toHaveBeenCalled();
  await expect(handlers.verify("123456")).resolves.toEqual({ kind: "signed-in" });
  expect(signIn.mfa.verifyEmailCode).toHaveBeenLastCalledWith({ code: "123456" });
  expect(signIn.finalize).toHaveBeenCalledTimes(1);

  await act(async () => { root.unmount(); });
});
