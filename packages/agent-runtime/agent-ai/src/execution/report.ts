export function redactSecrets(text: string, env: NodeJS.ProcessEnv): string {
  for (const key of ['FACTCHAT_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'CLAUDE_API_KEY']) {
    const value = env[key]; if (value && value.length > 4) text = text.split(value).join('[REDACTED]');
  }
  return text;
}
