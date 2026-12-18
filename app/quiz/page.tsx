import { QuizScreen } from "@/components/lesson-quiz";
import { scopeFromFields } from "@/src/core";

export const dynamic = "force-dynamic";

/**
 * The lesson quiz: /quiz?chat=<id> for one lesson, ?topic=<id> or
 * ?subject=<id> for a folder. Questions come from what the lessons already
 * stored; nothing here calls a model.
 */
export default async function QuizPage({
	searchParams,
}: {
	searchParams: Promise<{ chat?: string; subject?: string; topic?: string }>;
}) {
	const scope = scopeFromFields(await searchParams);
	if (!scope) {
		return <p data-testid="quiz-missing" className="p-6 text-sm text-muted-foreground">Open a quiz from a lesson or a folder in the list.</p>;
	}
	return <QuizScreen scope={scope} />;
}
