/** A tool-free answer cannot be evidence that an external action actually ran. */
export function unbackedExecutionClaim(text: string) {
    const prose = text.replace(/<team_update>[\s\S]*?<\/team_update>/g, '')
        .replace(/```[\s\S]*?```/g, '').split('\n').filter(line => !/^\s*>/.test(line)).join('\n');
    if (/<tool_calls?\b|<invoke\b[^>]*\bname\s*=/i.test(prose)) return true;
    return prose.split(/[。；;\n]/).some(line => {
        if (/(?:共享|粘贴|给出|提供)的?(?:文件)?(?:内容|材料|代码|文本)|\b(?:shared|pasted|provided) (?:content|text|code|snippet)\b/i.test(line) && !/磁盘|终端|启动|调用|执行|运行|写入|修改|创建|删除|搜索|检索|on disk|terminal|ran|executed|wrote|created|started|launched/i.test(line))
            return false;
        if (/(?:无法|不能|没有|尚未|不会|未曾|不曾|未能|并未).{0,16}(?:已|启动|调用|执行|读取|写入|创建)/i.test(line))
            return false;
        const affirmed = /(?:已(?:经|实际|成功|完成)*(?:启动|调用|执行|运行|读取|写入|修改|创建|删除|搜索|检索)|我刚刚)/.test(line);
        const action = /(?:启动|调用|执行|运行|读取|写入|修改|创建|删除|搜索|检索)/.test(line);
        const object = /(?:文件|命令|终端|shell|bash|子\s*agent|子代理|mcp|工具|网页|互联网|网络|测试)/i.test(line);
        const english = /\b(?:I(?:'ve| have)? (?:actually )?(?:ran|executed|read|wrote|created|started|launched)|(?:sub.?agent|tool|command|file) (?:has been|was) (?:started|executed|created))\b/i.test(line);
        return affirmed && action && object || english && /\b(?:file|command|sub.?agent|tool|terminal|test)\b/i.test(line);
    });
}
