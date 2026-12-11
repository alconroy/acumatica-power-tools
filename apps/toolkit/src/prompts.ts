import { readManagedPolicy } from '../../../packages/core/src/chrome';
import { buildSafeScreenLink } from '../../../packages/core/src/links';
import { classifyEnvironment } from '../../../packages/core/src/environments';
import { redactForAi } from '../../../packages/core/src/redact';
import type { EnvironmentProfile, PageContext } from '../../../packages/core/src/types';
export const PROMPT_PRESETS = [
  { id: 'explain-field', name: 'Explain this field', text: 'I am looking at Acumatica screen {screenId} ({screenName}) in the {ui} UI on {environment}. Below is the technical context of a field from the screen. Explain what this field is, which DAC and view it belongs to, and how I would reference it in a customization or Generic Inquiry.' },
  { id: 'support-ticket', name: 'Support ticket', text: 'Turn the following Acumatica context into a concise support ticket with a title, environment, screen, steps to reproduce, and a technical details section.' },
  { id: 'gi-help', name: 'Generic Inquiry help', text: 'Using the field context below from Acumatica screen {screenId}, suggest how to add this field to a Generic Inquiry, including the DAC, join hints and any caveats.' },
  { id: 'plain-english', name: 'Plain English', text: 'Explain in plain, non-technical English what the following Acumatica field is and what changing it would affect.' }
];
/** Used by Upgrade Test's Copy for AI. Only {environment} is filled; the failures are appended below it. */
export const UPGRADE_FAILURE_PROMPT = 'I am testing an Acumatica ERP site ({environment}) after an upgrade by opening its screens one at a time. The screens below failed. Each entry gives the Screen ID, its title, the workspaces it is in, the exception and the server stack trace recorded in the Acumatica trace. For each failure, explain the most likely cause in plain terms, say whether it points to a customization, a generic inquiry, a report or dashboard, or the Acumatica platform itself, and give the first thing to check or fix. Group screens that share a root cause, and say which failures you cannot diagnose from this information alone.';
export function fillPrompt(text: string, context: Record<string, string>): string {
  const allowed = new Set(['screenId', 'screenName', 'ui', 'environment', 'url']);
  return text.replace(/\{([^{}]+)\}/g, (match, key: string) => allowed.has(key) && Object.hasOwn(context, key) ? context[key] : match);
}
export async function copyForAI(text: string, page: PageContext): Promise<string> {
  const [settings, managed] = await Promise.all([
    chrome.storage.local.get(['aiPrompt', 'environmentProfiles', 'redactForAi']),
    readManagedPolicy(),
  ]);
  const profile = classifyEnvironment(page.url, (settings.environmentProfiles || []) as EnvironmentProfile[]);
  const shouldRedact = managed.redactForAi === true || settings.redactForAi === true;
  const prompt = fillPrompt(settings.aiPrompt ?? PROMPT_PRESETS[0].text, {
    screenId: page.screenId.value || 'Not exposed by this UI', screenName: page.screenName.value || 'Not exposed by this UI',
    ui: page.ui, environment: profile?.name || 'UNCLASSIFIED', url: buildSafeScreenLink(page, false)
  });
  if (!shouldRedact) return prompt + '\n\n' + text;
  const redacted = redactForAi(text);
  const safePrompt = redactForAi(prompt).text;
  return redacted.note ? `${safePrompt}\n\n${redacted.note}\n\n${redacted.text}` : `${safePrompt}\n\n${redacted.text}`;
}
