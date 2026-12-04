// 测试 preload：整个测试进程默认关闭 opencode-api 通道。
// 理由：新通道默认 auto，会在每次 `dia msg send` 里 spawn `opencode api`；
// 用例里既没有真 server，也不该联网/拖慢。要测通道本身请显式设 DIA_MSG_OPENCODE_API=auto|force
// 并把 DIA_MSG_API_BIN 指向 tests/fixtures/fake-opencode-api.sh。
process.env.DIA_MSG_OPENCODE_API ||= "off";
