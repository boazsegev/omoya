import Context from "../context.js";

const { ContentType, mimeOf } = Context;

/** Known text-only capability is authoritative; absent metadata is not a denial. */
export function modelHasNoImageInput(aiio) {
  const model = aiio?.model?.slice(aiio.model.indexOf("/") + 1);
  const input = aiio?.settings?.models?.[model]?.input;
  return Array.isArray(input) && input.length > 0 && !input.some((mode) => mode === "image" || mode === "vision");
}

/** Replace unsupported tool-result files on the wire without changing stored Context or user attachments. */
export function visibleResultBlocks(message, aiio) {
  const checksFiles = typeof aiio?.fileSupports === "function" && typeof aiio?.provider?.capabilities?.files === "function";
  if (!checksFiles && !modelHasNoImageInput(aiio)) return message.content ?? [];
  return (message.content ?? []).map((block) => {
    if (!isImage(block) && block?.type !== ContentType.Binary) return block;
    const fileMime = mimeOf(block) ?? (isImage(block) ? "image/png" : "application/octet-stream");
    if (checksFiles ? aiio.fileSupports(fileMime) : !isImage(block)) return block;
    const mime = mimeOf(block) ?? "image/png";
    const bytes = typeof block.content === "string" ? Buffer.from(block.content, "base64").length : 0;
    return { type: ContentType.Text, text: checksFiles
      ? `[file: ${fileMime}, ${bytes} bytes — not sent: ${aiio.model} does not accept this file type]`
      : `[image: ${mime}, ${bytes} bytes — not sent: model has no image input]` };
  });
}

/** Images include image-typed blocks and binary blocks with image media types. */
export function isImage(block) {
  return block?.type === ContentType.Image ||
    (block?.type === ContentType.Binary && String(mimeOf(block) ?? "").startsWith("image/"));
}

/** Recheck tool-result files against the current endpoint/model; leave user attachments and stored Context unchanged. */
export function visibleToolResults(context, aiio) {
  if (!(typeof aiio?.fileSupports === "function" && typeof aiio?.provider?.capabilities?.files === "function") && !modelHasNoImageInput(aiio)) return context;
  return context.map((message) => message?.type === Context.MessageType.ToolResult
    ? { ...message, content: visibleResultBlocks(message, aiio) } : message);
}

