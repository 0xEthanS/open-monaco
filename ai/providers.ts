import { createAnthropic } from "@ai-sdk/anthropic";
import { gateway } from "@ai-sdk/gateway";
import {
	extractReasoningMiddleware,
	wrapLanguageModel,
} from "ai";

const anthropic = createAnthropic({
	apiKey: process.env.ANTHROPIC_API_KEY,
});

const THINKING_SUFFIX_REGEX = /-thinking$/;

// Map this app's model IDs (e.g. "claude-sonnet-4.6") to Anthropic API IDs
// (e.g. "claude-sonnet-4-6"). Unlisted IDs fall back to dot -> hyphen.
const ANTHROPIC_MODEL_IDS: Record<string, string> = {
	"claude-opus-4.8": "claude-opus-4-8",
	"claude-sonnet-4.6": "claude-sonnet-4-6",
	"claude-haiku-4.5": "claude-haiku-4-5",
};

function toAnthropicModelId(modelId: string): string {
	const bare = modelId
		.replace(/^anthropic\//, "")
		.replace(THINKING_SUFFIX_REGEX, "");

	return ANTHROPIC_MODEL_IDS[bare] ?? bare.replace(/\./g, "-");
}

export function getLanguageModel(modelId: string) {
	const isReasoningModel =
		modelId.includes("reasoning") || modelId.endsWith("-thinking");

	const anthropicModelId = toAnthropicModelId(modelId);

	if (isReasoningModel) {
		return wrapLanguageModel({
			model: anthropic(anthropicModelId),
			middleware: extractReasoningMiddleware({ tagName: "thinking" }),
		});
	}

	return anthropic(anthropicModelId);
}

export function getTitleModel() {
	return gateway.languageModel("google/gemini-2.5-flash-lite");
}

export function getArtifactModel() {
	return gateway.languageModel("anthropic/claude-haiku-4.5");
}


