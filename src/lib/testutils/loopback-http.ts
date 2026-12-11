import { createServer } from "node:http";
import { once } from "node:events";

export async function listenOnLoopback(
  handle: (request: Request) => Response | Promise<Response>,
) {
  const server = createServer(async (incoming, outgoing) => {
    try {
      const body: Buffer[] = [];
      for await (const chunk of incoming) body.push(chunk);
      const request = new Request(
        `http://${incoming.headers.host}${incoming.url}`,
        {
          method: incoming.method,
          body:
            body.length > 0 ? new Uint8Array(Buffer.concat(body)) : undefined,
        },
      );
      const response = await handle(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      outgoing.writeHead(500).end(String(error));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing HTTP address");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
