-- 翻页感知处理器：用户在当前串首次翻页选词时，标记 ai_paged_input 并触发刷新，
-- 让 ai_filter 拉取后台预热好的 Tier 3 大模型纠错结果。

local M = {}

function M.func(key, env)
    if key:release() then return 2 end
    local repr = key:repr()
    if repr ~= "Page_Down" and repr ~= "equal" then
        return 2
    end

    local ctx = env.engine.context
    if not ctx or not ctx:is_composing() or ctx:get_option("ascii_mode") then
        return 2
    end

    local raw = ctx.input or ""
    if #raw < 2 or not raw:match("^[a-z]+$") then
        return 2
    end

    if ctx:get_property("ai_paged_input") ~= raw then
        ctx:set_property("ai_paged_input", raw)
        ctx:refresh_non_confirmed_composition()
        return 1
    end
    return 2
end

return M
