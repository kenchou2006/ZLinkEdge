import { NextRequest } from "next/server";
import { handleRoot } from "@/lib/shortener";

export const runtime = "edge";

export async function GET(req: NextRequest) {
  return handleRoot(req);
}
