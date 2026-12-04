-- 翻页与异步刷新感知处理器：
-- 1. 仅在当前输入已触发后台 Tier 3 预热或异步等待且用户首次翻页时，标记 ai_paged_input 并触发刷新；
-- 2. 收到内部唤醒键 F24（始终吞掉）或 Select（仅在存在未就绪异步等待时拦截）时，标记 ai_async_ready 并刷新候选栏；
-- 3. 当槽位 2 为 "..." 占位符时按数字 2，转为同步 Tier 3 兜底刷新，防止误上屏字面量 "..."。

local M = {}

function M.func(key, env)
    if key:release() then return 2 end
    local repr = key:repr()
    local ctx = env.engine.context
    if not ctx or not ctx:is_composing() then
        return 2
    end

    if repr == "Escape" or repr == "BackSpace" then
        ctx:set_property("ai_paged_input", "")
        ctx:set_property("ai_prewarm_input", "")
        ctx:set_property("ai_pending_input", "")
        ctx:set_property("ai_async_ready", "")
        return 2
    end

    if repr == "F24" then
        if not ctx:get_option("ascii_mode") then
            local raw = ctx.input or ""
            if #raw > 0 and ctx:get_property("ai_pending_input") == raw then
                ctx:set_property("ai_async_ready", raw)
                ctx:refresh_non_confirmed_composition()
            end
        end
        return 1
    end

    if repr == "Select" then
        if not ctx:get_option("ascii_mode") then
            local raw = ctx.input or ""
            if #raw > 0
                and ctx:get_property("ai_pending_input") == raw
                and ctx:get_property("ai_async_ready") ~= raw then
                ctx:set_property("ai_async_ready", raw)
                ctx:refresh_non_confirmed_composition()
                return 1
            end
        end
        return 2
    end

    if ctx:get_option("ascii_mode") then
        return 2
    end

    local raw = ctx.input or ""

    if repr == "2" then
        if #raw >= 2 and ctx:get_property("ai_pending_input") == raw and ctx:get_property("ai_async_ready") ~= raw then
            ctx:set_property("ai_paged_input", raw)
            ctx:refresh_non_confirmed_composition()
            return 1
        end
        return 2
    end

    if repr ~= "Page_Down" and repr ~= "equal" and repr ~= "period" then
        return 2
    end

    if #raw < 2 or not raw:match("^[a-z]+$") then
        return 2
    end

    if (ctx:get_property("ai_prewarm_input") == raw or ctx:get_property("ai_pending_input") == raw)
        and ctx:get_property("ai_paged_input") ~= raw then
        ctx:set_property("ai_paged_input", raw)
        ctx:refresh_non_confirmed_composition()
        return 1
    end
    return 2
end

return M
