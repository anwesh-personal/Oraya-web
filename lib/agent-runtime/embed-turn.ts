// One embed turn for a URL install. Blocking and stream both call this.
// The template is read now. This deployment's approved answers are included.
// A desktop brain is not.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatMessage } from "./types";
import type { GatewayConfig } from "./gateway";
import { composeAgentPrompt, type ComposeResult } from "./compose-prompt";
import { loadApprovedDeploymentQa, loadTemplateInstall } from "./template-install";
import { retrieveContext } from "./rag";
import type { RagResult } from "./types";

export interface EmbedTurnResult extends ComposeResult {
    rag: RagResult;
}

export async function prepareEmbedTurn(input: {
    supabase: SupabaseClient;
    widget: any;
    history: ChatMessage[];
    userMessage: string;
    memoryContext?: string | null;
    gateway: GatewayConfig | null;
}): Promise<EmbedTurnResult> {
    const { supabase, widget, history, userMessage, memoryContext, gateway } = input;
    const [install, approvedQa] = await Promise.all([
        loadTemplateInstall(supabase, widget?.template_id),
        loadApprovedDeploymentQa(supabase, widget.user_id, widget.id),
    ]);
    const rag = await retrieveContext({
        supabase,
        gateway,
        userId: widget.user_id,
        deploymentId: widget.id,
        query: userMessage,
        topK: install.retrieval?.topK,
    });
    const composed = composeAgentPrompt({
        widget,
        compiledCorePrompt: install.corePrompt,
        templateInstall: install,
        approvedQa,
        history,
        userMessage,
        rag,
        memoryContext,
    });
    return { ...composed, rag };
}
