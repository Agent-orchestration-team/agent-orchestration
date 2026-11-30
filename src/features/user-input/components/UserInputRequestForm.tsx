import { createUserInputRequest, type UserInputRequest } from "../userInputRequest";
import UserInputForm, { type ComposerActions, type InputExample } from "./UserInputForm";

import type { SubmissionReceipt } from "../hooks/useUserInput";
import type { ReactNode, Ref } from "react";

type Props = { scope?: string; actions?: Ref<ComposerActions>; modeControl?: ReactNode; onRequest: (request: UserInputRequest) => SubmissionReceipt | void; sending?: boolean; examples?: readonly InputExample[] };

export default function UserInputRequestForm({ onRequest, sending = false, examples, modeControl, actions, scope }: Props) {
  function handleSubmittedText(rawText: string) {
    if (sending) return;
    const request = createUserInputRequest(rawText);
    if (request) return onRequest(request);
  }

  return <UserInputForm scope={scope} actions={actions} modeControl={modeControl} examples={examples} sending={sending} onSubmitText={handleSubmittedText} />;
}
