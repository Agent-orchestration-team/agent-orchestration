import { createUserInputRequest, type UserInputRequest } from "../userInputRequest";
import UserInputForm, { type InputExample } from "./UserInputForm";

import type { ReactNode } from "react";

type Props = { modeControl?: ReactNode; onRequest: (request: UserInputRequest) => void; sending?: boolean; examples?: readonly InputExample[] };

export default function UserInputRequestForm({ onRequest, sending = false, examples, modeControl }: Props) {
  function handleSubmittedText(rawText: string) {
    if (sending) return;
    const request = createUserInputRequest(rawText);
    if (request) onRequest(request);
  }

  return <UserInputForm modeControl={modeControl} examples={examples} sending={sending} onSubmitText={handleSubmittedText} />;
}
