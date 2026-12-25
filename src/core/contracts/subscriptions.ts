/** Sign-ins this app used to offer. They cannot be connected any more, but old
 * sessions, saved model choices and usage records still carry these route names.
 * Kept so that history reads "GitHub Copilot" / "Grok" instead of a raw id, and
 * so a saved choice is refused with a clear reason, never sent anywhere else. */
export const RETIRED_SUBSCRIPTIONS = [
	{ logicalId: "github-copilot-subscription", label: "GitHub Copilot" },
	{ logicalId: "xai-subscription", label: "Grok" },
] as const;

/** The display name of a removed sign-in, or undefined for every live provider. */
export function retiredSubscriptionLabel(provider: string | undefined): string | undefined {
	return RETIRED_SUBSCRIPTIONS.find((entry) => entry.logicalId === provider)?.label;
}
