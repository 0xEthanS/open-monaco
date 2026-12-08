// @/app/dashboard/chat/page.tsx

import { cookies } from "next/headers";
import { Suspense } from "react";
import { Chat } from "@/components/chat/chat";
import { DataStreamHandler } from "@/components/chat-selection/data-stream-handler";
import { DEFAULT_CHAT_MODEL } from "@/ai/models";
import { generateUUID } from "@/lib/utils";






export default async function Page(
	{ 
		searchParams,
	}:{ 
		searchParams: Promise<{ [key: string]: string }>;
	}
) {


	const repoName = (await searchParams).site;


	return (
		<Suspense fallback={<div className="flex h-dvh" />}>
			<NewChatPage repoName={repoName} />
		</Suspense>
	);
}






async function NewChatPage(
	{
		repoName
	}: {
		repoName: string | undefined;
	}
) {


	const cookieStore = await cookies();


	const modelIdFromCookie = cookieStore.get("chat-model");


	const id = generateUUID();




	if (!modelIdFromCookie) {
		return (
			<>
				<Chat
					autoResume={false}
					chatId={id}
					initialChatModel={DEFAULT_CHAT_MODEL}
					initialMessages={[]}
					key={id}
					repoName={repoName}
				/>
				<DataStreamHandler />
			</>
		);
	}




	return (
		<>
			<Chat
				autoResume={false}
				chatId={id}
				initialChatModel={modelIdFromCookie.value}
				initialMessages={[]}
				key={id}
				repoName={repoName}
			/>
			<DataStreamHandler />
		</>
	);




}







