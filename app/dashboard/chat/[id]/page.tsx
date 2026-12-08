// @/app/dashboard/chat/[id]/page.tsx

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { auth } from "@/lib/auth/auth";
import { Chat } from "@/components/chat/chat";
import { DataStreamHandler } from "@/components/chat-selection/data-stream-handler";
import { DEFAULT_CHAT_MODEL } from "@/ai/models";
import { getChatById, getMessagesByChatId, userOwnsRepo } from "@/lib/db/queries";
import { isAdmin } from "@/lib/auth/admin";
import { convertToUIMessages } from "@/lib/utils";






export default function Page(
    { 
        params, 
        searchParams, 
    }: { 
        params: Promise<{ id: string }>, 
        searchParams: Promise<{ [key: string]: string }>;
    }
) {
    return (
        <Suspense fallback={<div className="flex h-dvh" />}>

            <ChatPage params={params} searchParams={searchParams} />

        </Suspense>
    );
}






async function ChatPage(
    { 
        params, 
        searchParams, 
    }: { 
        params: Promise<{ id: string }>, 
        searchParams: Promise<{ [key: string]: string }>;
    }
) {


    const repoName = (await searchParams).site;


    //console.log("---------- Repo Name: ", repoName);


    const { id } = await params;


    const chat = await getChatById({ id });


    if (!chat) {
        redirect("/dashboard/chat");
    }


    const session = await auth();


    if (!session) {
        redirect("/api/auth/guest");
    }


    if (chat.visibility === "private") {
        if (!session.user) {
            return notFound();
        }

        // An admin may open any user's chat to read it. They still can't
        // send to it: /api/chat refuses messages on a chat they don't own.
        if (session.user.id !== chat.userId && !isAdmin(session)) {
            return notFound();
        }
    }


    // Repo-scoping guard: the chat must belong to the website named in the URL,
    // and the viewer must own that website OR be an admin. (The private-
    // visibility check above also lets an admin through, to read the chat.)
    if (!session.user || !chat.repoName || chat.repoName !== repoName) {
        return notFound();
    }

    if (
        !isAdmin(session) &&
        !(await userOwnsRepo({ userId: session.user.id, repoName: chat.repoName }))
    ) {
        return notFound();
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
                    repoName={repoName}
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
                repoName={repoName}
            />
            <DataStreamHandler />
        </>
    );




}