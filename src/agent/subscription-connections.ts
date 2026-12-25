import { chatGPTBackgroundAllowed, chatGPTConnected, chatGPTScopeCurrent, onChatGPTChange } from "./chatgpt-bridge.ts";
import { retiredSubscriptionLabel } from "../core/contracts/subscriptions.ts";
import type { AdmissionScope } from "./subscription-request-cycle.ts";

export function isSubscriptionProvider(provider: string | undefined): boolean { return provider === "chatgpt"; }
export function subscriptionConnected(provider: string): boolean { return provider === "chatgpt" && chatGPTConnected(); }
/** Ordinary API connections have no subscription background-consent gate. A
 * removed sign-in can never run, so its automatic follow-ups stay queued until
 * the learner picks another model, exactly as for a disconnected one. */
export function connectionBackgroundAllowed(provider: string | undefined): boolean {
	if (provider === "chatgpt") return chatGPTBackgroundAllowed();
	return retiredSubscriptionLabel(provider) === undefined;
}
export function connectionScopeCurrent(provider: string, scope: AdmissionScope): boolean {
	return provider === "chatgpt" && chatGPTScopeCurrent(scope);
}
export function onSubscriptionChange(listener: () => void): () => void { return onChatGPTChange(listener); }
