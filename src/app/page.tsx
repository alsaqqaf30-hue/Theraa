import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/auth/session";

export default async function Home() {
  const session = await getCurrentSession();
  redirect(session?.user.emailVerified ? "/app" : "/login");
}
