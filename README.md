# Pan Agent

Pan Agent reads and edits project files and runs shell commands from your terminal. You can review tool requests and replay saved runs.

## Install

You’ll need Node.js 22.19.0 or newer, npm, and an interactive terminal. Pan uses Seatbelt on macOS. On x86-64 Linux, check the [Bubblewrap, FUSE and Python 3 requirements](docs/design/native-linux-sandbox.md#system-requirements).

```sh
npm install -g pan-agent
```

To try Pan offline without an API key, run `pan-agent demo`. You can also [watch a recorded session](https://github.com/pym96/Pan-agent/releases/download/v0.1.5/pan-agent-markdown-live.mp4).

## Configure your API

**macOS.** Run `pan-agent configure`. Press Enter at the provider, model and thinking prompts for the DeepSeek defaults. Choose `k` for Keychain, paste your DeepSeek API key at the hidden prompt, then enter `y` to save it.

**Linux (Bash or zsh).** Copy this block, then paste your DeepSeek API key at the prompt. The terminal hides it as you type.

```sh
{
  printf 'DeepSeek API key: '
  IFS= read -r -s DEEPSEEK_API_KEY
  printf '\n'
  export DEEPSEEK_API_KEY
}
```

Run `pan-agent configure` in the same terminal. Accept the DeepSeek defaults and choose `e` for environment credentials. Keep this terminal open for your first task. For Kimi Code, see the [provider setup guide](typescript/README.md#kimi-code).

## Run your first task

Change to your project directory and start Pan.

```sh
pan-agent
```

At **Write a task.**, enter `Create hello.txt containing Hello from Pan.` This sends the task to your provider and may incur charges. If the proposed write matches your request, approve it. Open `hello.txt` to check the result. Type `:exit` to quit.

In the source build, the default **adaptive** session keeps Shell sandboxed and asks before handing a link to your browser. Use `:details` to check permissions. [Compare launch modes](typescript/README.md#choose-a-session-mode).

[Package guide](typescript/README.md) · [MIT license](LICENSE)
