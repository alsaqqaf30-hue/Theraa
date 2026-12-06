import { z } from "zod";
import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { validationFailed } from "@/server/errors";
import { calendarDay, calendarRange, monthRange } from "@/server/services/calendar";

const q = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountId: z.string().uuid().optional(),
  show: z.enum(["all", "money", "due"]).optional(),
  state: z.enum(["open", "paid"]).optional(),
});

/** Month grid (default this month) or one day's entries with ?day= (M13). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const parsed = q.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) throw validationFailed(parsed.error.issues);
  const f = parsed.data;
  if (f.day) return { day: f.day, items: await calendarDay(ctx, f.day, f) };
  const month = f.month ?? new Date().toISOString().slice(0, 7);
  const { from, to } = monthRange(month);
  return calendarRange(ctx, from, to, f);
});
