import { CapturePage } from "@/components/capture-page";
import { readSettingsWithModelDefaults } from "@/src/server";
import { slotsConfigured } from "@/src/core";

export const dynamic = "force-dynamic";

export default function Page() {
	return <CapturePage initialConfigured={slotsConfigured(readSettingsWithModelDefaults()?.models)} />;
}
