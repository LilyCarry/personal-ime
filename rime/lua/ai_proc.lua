-- 翻页感知处理器：仅在当前输入已触发后台 Tier 3 预热（ai_prewarm_input）且用户首次翻页时，
-- 标记 ai_paged_input 并触发刷新；其余场景完全放行原生翻页，不吞键、不阻塞。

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
        return 2
    end

    if repr ~= "Page_Down" and repr ~= "equal" and repr ~= "period" then
        return 2
    end

    if ctx:get_option("ascii_mode") then
        return 2
    end

    local raw = ctx.input or ""
    if #raw < 2 or not raw:match("^[a-z]+$") then
        return 2
    end

    if ctx:get_property("ai_prewarm_input") == raw and ctx:get_property("ai_paged_input") ~= raw then
        ctx:set_property("ai_paged_input", raw)
        ctx:refresh_non_confirmed_composition()
        return 1
    end
    return 2
end

return M
