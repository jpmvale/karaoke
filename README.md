# Karaokê

Karaokê pessoal no navegador: você envia um MP3, o seu PC separa a voz (e, se quiser, todos os
instrumentos) usando a GPU, e o site toca a música sem voz com a letra sincronizada.

## Como funciona

```
┌──────────── navegador ────────────┐        ┌──────── app/ (Node) ─────────┐        ┌──── worker/ (Python, PC com GPU) ────┐
│ upload do MP3                     │ ─────▶ │ API + login por senha        │ ◀───── │ pede o próximo job da fila           │
│ player: volume/mute por stem      │ ◀───── │ SQLite (fila e músicas)      │        │ baixa o MP3, separa na RTX           │
│ letra sincronizada (LRCLIB)       │        │ arquivos em data/            │ ◀───── │ envia os stems em MP3                │
└───────────────────────────────────┘        └──────────────────────────────┘        └──────────────────────────────────────┘
```

- **app/**: servidor Node (Hono + SQLite nativo do Node) e interface React (Vite). Roda local agora e
  depois vai para a VPS sem mudanças: só troca o endereço no `.env` do worker.
- **worker/**: processo Python que roda no PC com a placa de vídeo. Ele só faz requisições de saída
  para o servidor (polling), então não precisa abrir porta nenhuma no PC.

### Separação de stems

Usa a biblioteca [audio-separator](https://pypi.org/project/audio-separator/):

| Modo | O que faz | Stems |
|---|---|---|
| **Só remover a voz** (padrão) | Modelo BS-RoFormer (`model_bs_roformer_ep_317_sdr_12.9755.ckpt`) | voz, instrumental |
| **Demux completo** | RoFormer tira a voz e o `htdemucs_6s` divide o instrumental | voz, bateria, baixo, guitarra, piano, outros |

Os modelos RoFormer são hoje o estado da arte para separar voz, bem acima do Demucs. O Demucs 6 stems
continua sendo a opção pronta mais prática para dividir os instrumentos. Os modelos são configuráveis no
`worker/.env`.

## Rodando localmente (Windows)

### 1. Pré-requisitos

```powershell
winget install OpenJS.NodeJS.LTS      # Node 22.18+ (de preferência 24 LTS)
winget install Python.Python.3.12
winget install Gyan.FFmpeg            # o worker usa ffmpeg para gerar os MP3
```

Driver da NVIDIA atualizado (testado com driver 610 e CUDA 13). Feche e abra o terminal depois de instalar.

### 2. Servidor + site

```powershell
cd app
npm install
copy .env.example .env
```

Edite `app/.env`: defina `APP_PASSWORD` (senha do site), `SESSION_SECRET` e `WORKER_TOKEN`
(dois textos longos e aleatórios; gere com `node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"`).

```powershell
npm run dev
```

Abra http://localhost:5173 e entre com a senha.

### 3. Worker de separação (GPU)

Em outro terminal:

```powershell
cd worker
py -3.12 -m venv .venv
.venv\Scripts\activate

# PyTorch com CUDA: confira o comando atual em https://pytorch.org/get-started/locally/
# (Windows, Pip, CUDA mais recente que o seu driver suporta). Exemplo testado na RTX 4060:
pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu130

pip install -e .
copy .env.example .env
```

Edite `worker/.env` e coloque o mesmo `WORKER_TOKEN` do `app/.env`. Confira se a GPU foi detectada:

```powershell
audio-separator --env_info    # deve mostrar CUDA disponível
karaoke-worker
```

Na primeira música, o worker baixa os modelos para `worker/models` (alguns centenas de MB).

## Usando

1. Envie um MP3. Se o nome do arquivo for `Artista - Título.mp3`, os campos são preenchidos sozinhos.
2. A música entra na fila; o worker pega, separa e devolve. A lista atualiza sozinha.
3. Clique em **Cantar**. A voz começa mutada; cada stem tem mute e volume próprios.
   **Espaço** pausa/continua. Se a letra estiver adiantada ou atrasada, ajuste em "Atraso da letra".
4. Uma música processada só sem voz pode ganhar o **Demux completo** depois, com um clique.

## Próximos passos

- Deploy na VPS (HTTPS com Caddy/Nginx, `NODE_ENV=production`, `npm run build && npm start`).
- Upload por link do YouTube.
