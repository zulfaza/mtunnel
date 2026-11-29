import installer from "../../../static/install.sh?raw";

export const prerender = true;

export function GET(): Response {
  return new Response(installer, {
    headers: { "content-type": "text/x-shellscript; charset=utf-8" },
  });
}
