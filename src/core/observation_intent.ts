const question = /^(?:请问|告诉我|我想知道|想知道|能告诉我)?[你妳]?(?:现在|此刻|这会儿?|目前|今天)?[你妳]?(?:(?:正在|在)?(?:干嘛|干吗|干啥|做些什么|做什么|做啥|忙些什么|忙什么|忙啥|忙吗|干什么)|在(?:哪儿?|哪里|什么地方)|身处何处|穿(?:的|了|着|的是|着的)?(?:什么|啥|哪件)(?:衣服|衣裳|裙子)?|什么打扮|什么穿搭|什么状态|在家吗|在运动吗|在健身吗|周围(?:是)?什么样(?:子)?|那边(?:天黑了吗|是白天还是晚上))[呢呀啊嘛吗吧～~]*$/;
const englishQuestion = /^(?:what are you (?:doing|wearing|up to)|where are you|what(?:'s| is) your outfit)(?: (?:right )?now| today)?$/i;
const photo = /(?:自拍|镜拍|对镜拍|拍照|(?:来|拍|发)一?张(?:你(?:现在)?的|现在的)?(?:照片|相片|近照)|看看你(?:现在|此刻)的样子|拍(?:一?张(?:现在的|你的)?(?:吧|呀|给我)?(?=$|[，。？?！!\s])|来看看|给我看)|发(?:张|一张|个)?(?:你|现在|的)*(?:照片|相片|近照)|看看你(?=$|[吧呀，。？?！!\s])|\bselfie\b|send (?:me )?(?:a )?(?:photo|picture)\b|show me (?:yourself|you)\b)/i;
const pastOrCreative = /(?:刚才|刚刚|之前|先前|那次|当时|上一次|上次|上一张|昨[天晚日]|前天|上周|上个月|去年|明天|后天|下周|将来|那时|曾经|以前|过去|回忆|想象|假[如装设]|如果|要不要|模拟一下|举例|翻译|转述|怎么回答|yesterday|tomorrow|last (?:week|night|month|year)|earlier|previous photo|imagine|pretend|what if|translate)/i;
const notNewPhoto = /(?:换上|换件|换身|试穿|近一点|再来一张(?!现在)|再拍一张刚才|镜子|对镜|镜拍|你去|先去|然后|(?:^|[，。？！,\s])我(?:想|在|要|来)?(?:给你)?(?:发|拍)|别拍|别发|不必拍|别给我|发的自拍|发过的自拍|拍的自拍|自拍发给谁|不要|不用拍|不想拍|照片里|自拍[杆照]里|怎么拍|怎么发|会自拍|自拍杆|自拍技巧|自拍很好|自拍好看|那张自拍|这张自拍|看过自拍|不是要|不要发|closer|mirror|don't|do not|my selfie)/i;

// Detailed context injection is deliberately broader than this write decision.
// Only classify the current admission. Never scan previous messages for consent.
export function observationIntent(text: string) {
  const clauses = text.trim().split(/[？?!！。，,；;\n.]+/).map(part => part.trim()).filter(Boolean);
  const readOnly = pastOrCreative.test(text);
  const current = !readOnly && clauses.some(part => question.test(part) || englishQuestion.test(part));
  const photoNow = !readOnly && photo.test(text) && !notNewPhoto.test(text) &&
    /发|拍(?:张|一张|照给我看|来看看|给我看)|来张|来一张|想看|看看你|^自拍[！!。]?$|send|show|take (?:me )?a|^selfie\b/i.test(text.trim());
  return { current, photoNow, readOnly, picture: photo.test(text) };
}

export function isCurrentStateQuery(query: string) {
  return /^(?:现在|此刻|目前|now|right now)[？?！!。.\s]*$/i.test(query.trim()) || observationIntent(query).current;
}

export function isReadOnlyQuery(query: string) {
  return pastOrCreative.test(query);
}
