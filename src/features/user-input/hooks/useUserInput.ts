import { useRef, useState, type FormEvent } from "react";
import { inputValidationMessage } from "../isValidUserInput";

export type SubmissionReceipt = { requestId: string; completed: Promise<boolean> };

export function useUserInput(onSubmitText: (text: string) => SubmissionReceipt | void) {
  const [value, updateValue] = useState("");
  const draft = useRef("");
  const revision = useRef(0);
  const accepted = useRef<string | null>(null);
  const composing = useRef(false);
  const validationMessage = inputValidationMessage(value);

  function setValue(text: string) {
    revision.current++;
    draft.current = text;
    updateValue(text);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = draft.current;
    if (composing.current || inputValidationMessage(raw)) return;
    const receipt = onSubmitText(raw);
    if (!receipt) return;
    accepted.current = receipt.requestId;
    const atSubmit = revision.current;
    draft.current = "";
    updateValue("");
    void receipt.completed.then(ok => {
      if (!ok && accepted.current === receipt.requestId && revision.current === atSubmit
          && !draft.current && !composing.current) setValue(raw);
    });
  }
  return { value, setValue, composing, isValid: !validationMessage, validationMessage, handleSubmit,
    invalidateRestore: () => { revision.current++; } };
}
