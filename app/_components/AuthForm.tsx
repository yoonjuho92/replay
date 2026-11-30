"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { AuthFormState } from "../login/actions";

type Props = {
  action: (
    prev: AuthFormState,
    formData: FormData,
  ) => Promise<AuthFormState>;
  submitLabel: string;
};

// 로컬 모드에서는 이메일이 아닌 아이디(예: 4040y)와 짧은 비밀번호로 로그인한다.
const LOCAL_DB = process.env.NEXT_PUBLIC_LOCAL_DB === "1";

export function AuthForm({ action, submitLabel }: Props) {
  const [state, formAction] = useActionState<AuthFormState, FormData>(
    action,
    { error: null },
  );

  return (
    <form
      action={formAction}
      className="flex w-full max-w-sm flex-col gap-4 text-[#503836]"
    >
      <label className="flex flex-col gap-1 text-sm font-bold">
        {LOCAL_DB ? "아이디" : "이메일"}
        <input
          type={LOCAL_DB ? "text" : "email"}
          name="email"
          required
          autoComplete={LOCAL_DB ? "username" : "email"}
          className="rounded border border-[#CCE7D7] bg-white px-3 py-2 text-base font-normal"
        />
      </label>

      <label className="flex flex-col gap-1 text-sm font-bold">
        비밀번호
        <input
          type="password"
          name="password"
          required
          minLength={LOCAL_DB ? undefined : 6}
          autoComplete="current-password"
          className="rounded border border-[#CCE7D7] bg-white px-3 py-2 text-base font-normal"
        />
      </label>

      {state.error && (
        <p className="text-sm text-[#B0413E]">{state.error}</p>
      )}

      <SubmitButton label={submitLabel} />
    </form>
  );
}

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="mt-2 rounded-md bg-[#503836] px-10 py-2 text-base font-bold text-white transition-colors hover:bg-[#3d2a28] disabled:opacity-60"
    >
      {pending ? "처리 중..." : label}
    </button>
  );
}
