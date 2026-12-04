-- 双层本地 AI 滤镜（Tier 2 上下文 Ranker 毫秒级重排 + Tier 3 按需/翻页大模型兜底）
-- 依赖 ime_bridge.dll（长连接复用），服务未启动时 <0.5ms 无感回退原生雾凇

local M = {}

local bridge = nil

local function load_bridge()
    if bridge then return bridge end
    local dll_path = rime_api:get_user_data_dir() .. "\\lua\\ime_bridge.dll"
    local loader, _ = package.loadlib(dll_path, "luaopen_ime_bridge")
    if loader then
        bridge = loader()
    end
    return bridge
end

local function json_escape(str)
    if not str then return "" end
    str = tostring(str)
    str = str:gsub("\\", "\\\\"):gsub('"', '\\"'):gsub("\n", "\\n"):gsub("\r", "\\r"):gsub("\t", "\\t")
    return str
end

local function json_str_array(arr)
    local parts = {}
    for i = 1, #arr do
        parts[i] = '"' .. json_escape(arr[i]) .. '"'
    end
    return "[" .. table.concat(parts, ",") .. "]"
end

-- 从 {"<key>":["一下","一些"]} 解析字符串数组
local function parse_str_array(json_str, key)
    if not json_str or #json_str == 0 then return {} end
    local arr_body = json_str:match('"' .. key .. '"%s*:%s*%[(.-)%]')
    if not arr_body or #arr_body == 0 then return {} end
    local res = {}
    for item in arr_body:gmatch('"(.-)"') do
        local s = item:gsub('\\"', '"'):gsub('\\\\', '\\')
        if #s > 0 then
            table.insert(res, s)
        end
    end
    return res
end

local function parse_cands(json_str)
    return parse_str_array(json_str, "cands")
end

-- 从 {"order":[0,2,1]} 解析 1-based 索引数组
local function parse_order(json_str)
    if not json_str or #json_str == 0 then return nil end
    local arr_body = json_str:match('"order"%s*:%s*%[(.-)%]')
    if not arr_body or #arr_body == 0 then return nil end
    local res = {}
    for num in arr_body:gmatch("(%d+)") do
        table.insert(res, tonumber(num) + 1)
    end
    return #res > 0 and res or nil
end

local function parse_bool_field(json_str, key)
    if not json_str or #json_str == 0 then return false end
    return json_str:match('"' .. key .. '"%s*:%s*true') ~= nil
end

local function utf8_tail(text, max_chars)
    if not text or #text == 0 then return "" end
    local len = utf8.len(text)
    if not len or len <= max_chars then return text end
    local offset = utf8.offset(text, len - max_chars + 1)
    return offset and text:sub(offset) or text
end

local function utf8_len_safe(text)
    if not text or #text == 0 then return 0 end
    return utf8.len(text) or #text
end

local function get_recent_context(env)
    local now = os.time()
    if env.ai_last_ts > 0 and (now - env.ai_last_ts) <= 60 then
        return env.ai_prev_context
    end
    return ""
end

function M.init(env)
    load_bridge()
    env.ai_prev_context = ""
    env.ai_last_ts = 0
    env.tier3_cache_key = nil
    env.tier3_cache_cands = {}
    env.rank_cache_key = nil
    env.rank_cache_order = nil
    env.rank_cache_prewarmed = false
    env.rank_cache_pending = false
    env.rank_cache_tier3_ready = false
    env.rank_cache_tier3_cands = {}

    env.ai_commit_notifier = env.engine.context.commit_notifier:connect(function(ctx)
        pcall(function()
            local now = os.time()
            local committed = ctx:get_commit_text() or ""
            if env.ai_last_ts > 0 and (now - env.ai_last_ts) > 60 then
                env.ai_prev_context = ""
            end
            if ctx:get_option("ascii_mode") then
                env.ai_prev_context = ""
                return
            end
            if #committed > 0 then
                env.ai_prev_context = utf8_tail(env.ai_prev_context .. committed, 64)
                env.ai_last_ts = now
            end
            env.tier3_cache_key = nil
            env.rank_cache_key = nil
            env.rank_cache_prewarmed = false
            env.rank_cache_pending = false
            env.rank_cache_tier3_ready = false
            env.rank_cache_tier3_cands = {}
            ctx:set_property("ai_paged_input", "")
            ctx:set_property("ai_prewarm_input", "")
            ctx:set_property("ai_pending_input", "")
            ctx:set_property("ai_async_ready", "")
        end)
    end)
end

local function query_tier3(env, prev_ctx, clean_keys, cache_only, timeout_ms)
    local ck = prev_ctx .. "\t" .. clean_keys
    if env.tier3_cache_key == ck and (not cache_only or #env.tier3_cache_cands > 0) then
        return env.tier3_cache_cands
    end
    local ai_cands = {}
    local payload
    local timeout
    if cache_only then
        payload = string.format('{"mode":"tier3","ctx":"%s","keys":"%s","cache_only":true}', json_escape(prev_ctx), clean_keys)
        timeout = timeout_ms or 20
    else
        payload = string.format('{"mode":"tier3","ctx":"%s","keys":"%s"}', json_escape(prev_ctx), clean_keys)
        timeout = timeout_ms or 700
    end
    local ok, resp = pcall(bridge.query, "127.0.0.1", 18765, payload, timeout)
    if ok and resp then
        ai_cands = parse_cands(resp)
    end
    if not cache_only or #ai_cands > 0 then
        env.tier3_cache_key = ck
        env.tier3_cache_cands = ai_cands
    end
    return ai_cands
end

local function yield_tier3_merged(input, ai_cands, start_pos, end_pos, preserve_end)
    local seen = {}
    local rime_cands = {}
    local idx = 0
    for cand in input:iter() do
        if idx == 0 and (not preserve_end or end_pos <= start_pos) then
            start_pos = cand.start
            end_pos = cand._end
        end
        table.insert(rime_cands, cand)
        idx = idx + 1
        if idx >= 15 then break end
    end

    local ai1 = ai_cands[1]
    if ai1 and #ai1 > 0 then
        local c = Candidate("ai", start_pos, end_pos, ai1, "[AI]")
        c.quality = 100
        yield(c)
        seen[ai1] = true
    end

    if #rime_cands >= 1 and not seen[rime_cands[1].text] then
        seen[rime_cands[1].text] = true
        yield(rime_cands[1])
    end

    if #ai_cands >= 2 and not seen[ai_cands[2]] then
        local c2 = Candidate("ai", start_pos, end_pos, ai_cands[2], "[AI]")
        c2.quality = 90
        yield(c2)
        seen[ai_cands[2]] = true
    end

    for i = 2, #rime_cands do
        local rc = rime_cands[i]
        if not seen[rc.text] then
            seen[rc.text] = true
            yield(rc)
        end
    end
    for cand in input:iter() do
        if not seen[cand.text] then
            seen[cand.text] = true
            yield(cand)
        end
    end
end

function M.func(input, env)
    local ctx = env.engine.context
    if not bridge or ctx:get_option("ascii_mode") then
        for cand in input:iter() do
            yield(cand)
        end
        return
    end

    local raw = ctx.input or ""
    local comp = ctx.composition
    local seg = (comp and not comp:empty()) and comp:back() or nil
    local start_pos = seg and seg.start or 0
    local end_pos = seg and seg._end or #raw
    local tail_keys = raw:sub(start_pos + 1)
    local prev_ctx = get_recent_context(env)

    -- 路径 A：显式单引号触发（yixa'）或翻页触发（ai_proc 标记）走 Tier 3 大模型兜底
    local quote_keys = tail_keys:match("^([a-z]+)'$")
    local paged_hit = (ctx:get_property("ai_paged_input") == raw) and tail_keys:match("^([a-z]+)$")
    local tier3_keys = quote_keys or paged_hit
    if tier3_keys and #tier3_keys >= 2 and #tier3_keys <= 32 then
        local ai_cands = query_tier3(env, prev_ctx, tier3_keys)
        if #ai_cands > 0 then
            local tier3_end = quote_keys and #raw or end_pos
            yield_tier3_merged(input, ai_cands, start_pos, tier3_end, quote_keys ~= nil)
            return
        end
    end

    -- 路径 B：日常纯字母输入走 Tier 2 通用上下文 Ranker（仅在完整覆盖全串的多字候选原槽位内重排）
    local seg_keys = raw:sub(start_pos + 1, end_pos)
    if not seg_keys:match("^[a-z]+$") or #seg_keys < 2 or #seg_keys > 32 then
        for cand in input:iter() do
            yield(cand)
        end
        return
    end

    local rime_cands = {}
    local idx = 0
    for cand in input:iter() do
        table.insert(rime_cands, cand)
        idx = idx + 1
        if idx >= 20 then break end
    end

    if #rime_cands == 0 then
        return
    end

    local full_slots = {}
    local full_cands = {}
    local full_texts = {}
    local allow_head = true

    for i, cand in ipairs(rime_cands) do
        if allow_head and cand.type == "recent" then
            -- 保护前置 [忆] 短期记忆候选位置不变
        else
            allow_head = false
            if cand._end == end_pos and utf8_len_safe(cand.text) >= 2 and #full_cands < 16 then
                table.insert(full_slots, i)
                table.insert(full_cands, cand)
                table.insert(full_texts, cand.text)
            end
        end
    end

    local top1 = rime_cands[1]
    local fragmented = (top1._end < end_pos) or (#seg_keys >= 4 and utf8_len_safe(top1.text) <= 1)

    local order = nil
    local prewarmed = false
    local pending = false
    local tier3_ready = false
    local inline_tier3 = {}
    if #full_cands >= 2 or (fragmented and #seg_keys >= 4) then
        local ck = prev_ctx .. "\t" .. seg_keys .. "\t" .. table.concat(full_texts, "\x1f") .. "\t" .. (fragmented and "1" or "0")
        if env.rank_cache_key == ck then
            order = env.rank_cache_order
            prewarmed = env.rank_cache_prewarmed
            pending = env.rank_cache_pending
            tier3_ready = env.rank_cache_tier3_ready
            inline_tier3 = env.rank_cache_tier3_cands or {}
        else
            local payload = string.format(
                '{"mode":"rerank","ctx":"%s","keys":"%s","cands":%s,"prewarm":true,"fragmented":%s}',
                json_escape(prev_ctx),
                seg_keys,
                json_str_array(full_texts),
                fragmented and "true" or "false"
            )
            local ok, resp = pcall(bridge.query, "127.0.0.1", 18765, payload, 35)
            if ok and resp then
                order = parse_order(resp)
                prewarmed = parse_bool_field(resp, "prewarmed")
                pending = parse_bool_field(resp, "pending")
                tier3_ready = parse_bool_field(resp, "tier3_ready")
                inline_tier3 = parse_str_array(resp, "tier3_cands")
            end
            env.rank_cache_key = ck
            env.rank_cache_order = order
            env.rank_cache_prewarmed = prewarmed
            env.rank_cache_pending = pending
            env.rank_cache_tier3_ready = tier3_ready
            env.rank_cache_tier3_cands = inline_tier3
        end
    end

    if prewarmed then
        ctx:set_property("ai_prewarm_input", raw)
    elseif ctx:get_property("ai_prewarm_input") == raw then
        ctx:set_property("ai_prewarm_input", "")
    end

    if order and #order == #full_cands then
        for k, slot in ipairs(full_slots) do
            local target = full_cands[order[k]]
            if target then
                rime_cands[slot] = target
            end
        end
    end

    local async_ready_hit = (ctx:get_property("ai_async_ready") == raw)
    local slot2_ai = {}
    if tier3_ready and #inline_tier3 > 0 then
        slot2_ai = inline_tier3
    elseif async_ready_hit then
        slot2_ai = query_tier3(env, prev_ctx, seg_keys, true, 20)
    end

    if #slot2_ai > 0 then
        ctx:set_property("ai_pending_input", "")
    elseif pending and not async_ready_hit then
        ctx:set_property("ai_pending_input", raw)
    elseif ctx:get_property("ai_pending_input") == raw then
        ctx:set_property("ai_pending_input", "")
    end

    local seen = {}
    local top = rime_cands[1]
    seen[top.text] = true
    yield(top)

    if #slot2_ai > 0 then
        local injected = 0
        for _, ai_text in ipairs(slot2_ai) do
            if ai_text and #ai_text > 0 and not seen[ai_text] then
                local c = Candidate("ai", start_pos, end_pos, ai_text, "[AI]")
                c.quality = (injected == 0) and 95 or 90
                yield(c)
                seen[ai_text] = true
                injected = injected + 1
                if injected >= 2 then break end
            end
        end
    elseif pending and not async_ready_hit then
        yield(Candidate("ai_pending", start_pos, end_pos, "...", "[AI思考中]"))
    end

    for i = 2, #rime_cands do
        local cand = rime_cands[i]
        if not seen[cand.text] then
            seen[cand.text] = true
            yield(cand)
        end
    end

    for cand in input:iter() do
        if not seen[cand.text] then
            seen[cand.text] = true
            yield(cand)
        end
    end
end

function M.fini(env)
    if env.ai_commit_notifier then
        env.ai_commit_notifier:disconnect()
    end
end

return M
