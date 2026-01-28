import { NextRequest } from "next/server";
import { handleCode } from "@/lib/shortener";

export const runtime = "edge";

export async function GET(req: NextRequest, context: { params: { code: string | string[] } | Promise<{ code: string | string[] }> }) {
  const { code } = await context.params;
  const joined = Array.isArray(code) ? code.join("/") : code;
  return handleCode(req, joined);
}
