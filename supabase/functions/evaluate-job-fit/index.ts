import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { hasAcceptedCareerProfileAccess } from "../_shared/careerProfileEligibility.ts";
import { createJobEvaluationHandler } from "../_shared/evaluationPipelineHandler.ts";
import { evaluateJobFitForUser } from "../_shared/evaluationPipelineRuntime.ts";

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) throw new Error("Supabase service client is not configured");
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

Deno.serve(createJobEvaluationHandler({
  async authenticate(request) {
    const token = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    if (!token) return null;
    const { data, error } = await serviceClient().auth.getUser(token);
    return error || !data.user ? null : data.user.id;
  },
  hasAccess: (userId) => hasAcceptedCareerProfileAccess(serviceClient(), userId),
  evaluate: (userId, body) => evaluateJobFitForUser(serviceClient(), userId, body),
}));
