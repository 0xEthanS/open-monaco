import { z } from "zod";

const textPartSchema = z.object({
  type: z.enum(["text"]),
  text: z.string().min(1).max(2000),
});

// An image the user attached for their website. By the time it is in a
// message it has been added to the site (components/chat/multimodal-input.tsx):
// `name` is its address on the site, `url` where it can be seen now.
const filePartSchema = z.object({
  type: z.enum(["file"]),
  mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  name: z.string().min(1).max(600),
  url: z.string().url().max(2000),
});

const partSchema = z.union([textPartSchema, filePartSchema]);

const userMessageSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(["user"]),
  parts: z.array(partSchema),
});

// For tool approval flows, we accept all messages (more permissive schema)
const messageSchema = z.object({
  id: z.string(),
  role: z.string(),
  parts: z.array(z.any()),
});

export const postRequestBodySchema = z.object({
  id: z.string().uuid(),
  // Either a single new message or all messages (for tool approvals)
  message: userMessageSchema.optional(),
  messages: z.array(messageSchema).optional(),
  repoName: z.string().optional(),
  selectedChatModel: z.string(),
  selectedCodeBlock: z.string().optional(),
  selectedCodeSnippet: z.string().optional(),
  selectedSourceLocation: z.any(),
});

export type PostRequestBody = z.infer<typeof postRequestBodySchema>;
