/**
 * Read the body as text, giving up (null) once it passes `maxBytes`. The
 * Content-Length check only catches honest clients; this also bounds a body
 * sent without the header or with an understated one.
 */
export async function readBodyWithLimit(
    request: Request,
    maxBytes: number,
): Promise<string | null> {
    if (!request.body) return '';

    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;

    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;

        size += value.byteLength;
        if (size > maxBytes) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }

    return new TextDecoder().decode(Buffer.concat(chunks));
}
