/**
 * 本地假模型：只用于冒烟测试。按提示词关键词返回确定性的 concept / script / storyboard JSON，
 * 以 OpenAI 兼容的 SSE 流式格式吐出，这样整条节点链路不用真 Key 也能验证。
 */
import http from 'node:http';

const PORT = Number(process.env.MOCK_LLM_PORT ?? 4599);

const cast = [
  { id: 'c1', name: '田中さん', nameNative: '田中', role: '咖啡店店员', traits: '认真、耐心' },
  { id: 'c2', name: 'リーさん', nameNative: '小李', role: '交换生', traits: '好奇、有点紧张' },
];

function concept() {
  return {
    alternatives: ['阳光咖啡馆', '雨天车站', '周末书店'].map((title, index) => ({
      title, logline: '交换生向店员问路，两人从陌生到相约同行', setting: title,
      timeOfDay: ['morning', 'evening', 'day'][index],
      characters: cast, goal: '用目标语言完成问路与邀约', conflict: '表达不清导致误会',
      tone: '轻松友好', targetStructures: ['～ませんか', '～てください'], vocabulary: ['駅', '案内', '時間'],
    })),
  };
}

const turns = [
  ['t1', 'c1', 'いらっしゃいませ。ご注文はお決まりですか。', '欢迎光临，您决定好点什么了吗？'],
  ['t2', 'c2', 'すみません、駅へ行きたいのですが。', '不好意思，我想去车站。'],
  ['t3', 'c1', '駅ですか。ここから歩いて十分くらいです。', '车站啊，从这里走大概十分钟。'],
  ['b1a', 'c2', 'わかりました。地図をいただけますか。', '明白了，可以给我一张地图吗？'],
  ['b1b', 'c2', '本当に歩いて行けますか。少し不安です。', '真的能走过去吗？我有点担心。'],
  ['t4', 'c1', 'はい、こちらが地図です。心配しないでください。', '给，这是地图，请别担心。'],
  ['t5', 'c2', 'ありがとうございます。時間は大丈夫ですか。', '谢谢，时间还来得及吗？'],
  ['t6', 'c1', '大丈夫です。急がなくてもいいですよ。', '来得及，不用着急。'],
  ['t7', 'c2', 'じゃあ、行ってみます。', '那我去试试看。'],
  ['t8', 'c1', 'またどうぞ。good luckです。', '欢迎再来，祝你好运。'],
] as const;

function script() {
  const items = turns.map(([id, speaker, text, translation]) => ({
    id, speaker, text, translation, emotion: 'neutral',
    action: '微笑', grammarPoint: '～てください',
    ...(id === 't3' ? {
      choices: [
        { id: 'a', label: '地図をください', labelZh: '要一张地图', hint: '继续问路', nextTurnId: 'b1a' },
        { id: 'b', label: '不安だと言う', labelZh: '表达担心', hint: '坦白不确定', nextTurnId: 'b1b' },
      ],
      nextTurnId: 't4',
    } : {}),
    ...(id === 'b1a' || id === 'b1b' ? { nextTurnId: 't4' } : {}),
    ...(id === 't7' ? { nextTurnId: 't8' } : {}),
  }));
  return { title: '车站问路', turns: items };
}

function storyboard() {
  return {
    shots: turns.map(([id], index) => ({
      id: `s${index + 1}`, turnId: id,
      shotType: index % 3 === 0 ? 'wide' : 'two-shot',
      background: index > 3 ? 'street' : 'cafe',
      timeOfDay: 'morning',
      characters: cast.map((c, i) => ({ id: c.id, x: i === 0 ? 0.34 : 0.66, pose: 'stand', expression: 'neutral', facing: 'front' })),
      cameraMove: index % 2 ? 'push-in' : 'static',
      transition: index % 2 ? 'dissolve' : 'cut',
      note: '两人对话，背景轻虚化',
    })),
  };
}

http.createServer((req, res) => {
  if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const parsed = JSON.parse(body) as { messages?: Array<{ content: string }> };
    const user = parsed.messages?.[1]?.content ?? '';
    const payload = user.includes('alternatives') ? concept()
      : user.includes('turns 共') ? script()
        : user.includes('shots') ? storyboard()
          : { ok: true };
    const text = JSON.stringify(payload);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (let i = 0; i < text.length; i += 160) {
      const chunk = text.slice(i, i + 160);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
}).listen(PORT, '127.0.0.1', () => console.log(`mock llm on http://127.0.0.1:${PORT}/v1`));

export {};
