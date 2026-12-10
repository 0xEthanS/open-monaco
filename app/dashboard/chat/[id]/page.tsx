// @/app/dashboard/chat/[id]/page.tsx

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { Chat } from "@/components/chat/chat";
import { DataStreamHandler } from "@/components/chat-selection/data-stream-handler";
import { DEFAULT_CHAT_MODEL } from "@/ai/models";
import { getChatById, getMessagesByChatId } from "@/lib/db/queries";
import { convertToUIMessages } from "@/lib/utils";






export default function Page(
    { 
        params, 
    }: { 
        params: Promise<{ id: string }>, 
    }
) {
    return (
        <Suspense fallback={<div className="flex h-dvh" />}>

            <ChatPage params={params} />

        </Suspense>
    );
}






async function ChatPage(
    { 
        params,
    }: { 
        params: Promise<{ id: string }>, 
    }
) {


    //console.log("---------- Repo Name: ", repoName);


    const { id } = await params;


    const chat = await getChatById({ id });


    if (!chat) {
        redirect("/dashboard/chat");
    }


    const messagesFromDb = await getMessagesByChatId({
        id,
    });


    const uiMessages = convertToUIMessages(messagesFromDb);


    const cookieStore = await cookies();


    const chatModelFromCookie = cookieStore.get("chat-model");




    if (!chatModelFromCookie) {
        return (
            <>
                <Chat
                    autoResume={true}
                    chatId={chat.id}
                    initialChatModel={DEFAULT_CHAT_MODEL}
                    initialMessages={uiMessages}
                />
                <DataStreamHandler />
            </>
        );
    }




    return (
        <>
            <Chat
                autoResume={true}
                chatId={chat.id}
                initialChatModel={chatModelFromCookie.value}
                initialMessages={uiMessages}
            />
            <DataStreamHandler />
        </>
    );




}