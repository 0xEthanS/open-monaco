import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { schema } from '@/services/renderer/schema';

import { 
	streamText,
	Output,
	LanguageModel, 
	type ModelMessage 
} from 'ai';




export const maxDuration = 300




const models = { 
	"claude-haiku-4-5": { modelNameString: "claude-haiku-4-5-20251001", providerId: "anthropic" }, 
	"claude-sonnet-4-5": { modelNameString: "claude-sonnet-4-5-20250929", providerId: "anthropic" }, 
	"claude-opus-4-5": { modelNameString: "claude-opus-4-5-20251101", providerId: "anthropic" } 
}




const model = models["claude-haiku-4-5"]




export async function POST(req: Request) {


	const { 
        messages 
    }:{ 
        messages: ModelMessage[] 
    } = await req.json()


	const modelClient = () => {
		const providerConfigs = {
			anthropic: () => createAnthropic()(model.modelNameString),
			openai: () => createOpenAI()(model.modelNameString),
			google: () => createGoogleGenerativeAI()(model.modelNameString),
		};
		const createClient = providerConfigs[model.providerId as keyof typeof providerConfigs];
		return createClient();
	}

	try {


		const result = streamText({
			model: modelClient() as LanguageModel,
			output: Output.object({
				schema,
			}),
			system: `
				You are a skilled software engineer.
				You do not make mistakes.
				Generate an fragment.
				You can install additional dependencies.
				Do not touch project dependencies files like package.json, package-lock.json, requirements.txt, etc.
				Do not wrap code in backticks.
				Always break the lines correctly.
				You can use the following template:
                    Use a functional declaration for components like: export default function Home() {}
                    Use React
                    Use Tailwind
				${``}
			`,
			messages,
			maxRetries: 0,
		})

		return result.toTextStreamResponse()


	} catch (error: any) {
		console.log("---------- @/api/chat --- Error: ", error)
		return new Response(JSON.stringify({ error: error.message }), {
			status: 500,
			headers: { 'Content-Type': 'application/json' }
		})
	}
}







