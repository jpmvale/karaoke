# Karaokê

Karaokê no navegador: quem tem conta envia uma música (arquivo ou link do YouTube), o seu PC separa a voz (e, se quiser, todos os
instrumentos) usando a GPU, e o site toca a música sem voz com a letra sincronizada.

## Como funciona

```
┌──────────── navegador ────────────┐        ┌──────── app/ (Node) ─────────┐        ┌──── worker/ (Python, PC com GPU) ────┐
│ upload do MP3                     │ ─────▶ │ API + contas de usuário      │ ◀───── │ pede o próximo job da fila           │
│ player: volume/mute por stem      │ ◀───── │ SQLite (fila e músicas)      │        │ baixa o MP3, separa na RTX           │
│ letra sincronizada (LRCLIB)       │        │ arquivos em data/            │ ◀───── │ envia os stems em MP3                │
└───────────────────────────────────┘        └──────────────────────────────┘        └──────────────────────────────────────┘
```

- **app/**: servidor Node (Hono + SQLite nativo do Node) e interface React (Vite). Roda local ou na VPS
  (Docker + Caddy, em `deploy/`); o worker só precisa saber o endereço.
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

## Letras e álbuns

- **Letra**: LRCLIB (letras sincronizadas por linha).
- **Álbum, ano e capa**: MusicBrainz (base aberta) com a capa do Cover Art Archive; prefere o
  lançamento original (álbum oficial mais antigo, sem coletâneas e ao vivo). Se não achar ou não
  houver capa, usa a iTunes Search API. A busca roda no servidor logo depois do envio; a capa fica
  salva junto da música. Pelo menu ⋯ da capa dá para buscar de novo.

## Contas

O site é aberto: qualquer pessoa entra sem senha, pede músicas e canta. Cada navegador vira um
**visitante** (conta automática `visitante-xxxxxx`, guardada num cookie de 30 dias) para ter favoritos,
playlists e "meus pedidos". Visitantes que nunca pediram música somem depois de 45 dias.

Para não lotar a GPU do PC, visitantes de um mesmo IP pedem no máximo `GUEST_REQUESTS_PER_IP_PER_HOUR`
músicas por hora (padrão 6, contando separar de novo), e cada IP cria no máximo `GUESTS_PER_IP_PER_HOUR`
visitantes por hora (padrão 30; passou disso, a pessoa só vê o site). Valem também os limites por pessoa
do painel (pedidos na fila e espaço). Visitante só troca a letra das músicas que ele mesmo pediu.

Contas com senha continuam existindo para o admin e para quem ele quiser (menu do visitante →
**Entrar com conta**, ou `#/entrar`). Na primeira vez que o servidor sobe, ele cria o admin com
`ADMIN_USERNAME` e `ADMIN_PASSWORD` do `.env`. Depois disso, o admin cria outras contas em **Usuários**.
Contas não têm o limite por IP. Só quem pediu ou o admin pode editar ou apagar uma música.

## Status do PC

O worker manda um sinal de vida a cada 10s. Sem sinal por 30s, o site mostra **PC desligado**: os
pedidos continuam sendo aceitos e ficam na fila até o PC ligar. Se o PC desligar no meio de uma
separação, a música volta para a fila sozinha depois de 2 minutos.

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

Edite `app/.env`: defina `ADMIN_PASSWORD`, `SESSION_SECRET` e `WORKER_TOKEN` (textos longos e aleatórios;
gere com `node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"`).

```powershell
npm run dev
```

Abra http://localhost:5173 e entre com o admin.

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

Edite `worker/.env`: `WORKER_TOKEN` igual ao do servidor e `SERVER_URL` apontando para ele
(`http://localhost:8787` local, ou `https://seu-dominio` em produção).

```powershell
audio-separator --env_info    # deve mostrar CUDA disponível
karaoke-worker
```

Na primeira música, o worker baixa os modelos para `worker/models`.

**Iniciar com o Windows:** rode uma vez `powershell -ExecutionPolicy Bypass -File install-autostart.ps1`
dentro de `worker/`. Isso cria a tarefa agendada `KaraokeWorker`, que sobe o worker em segundo plano no
login e o reinicia se cair. Log em `worker/logs/worker.log`.

## Publicando na VPS

Precisa de Docker na VPS e de um domínio apontando para ela (registro A).

```bash
git clone https://github.com/jpmvale/karaoke && cd karaoke/deploy
cp .env.example .env   # preencha DOMAIN, ADMIN_PASSWORD, SESSION_SECRET, WORKER_TOKEN
docker compose up -d --build
```

O Caddy emite o certificado HTTPS sozinho. Os dados (banco e áudios) ficam no volume `karaoke-data`.
Para atualizar: `git pull && docker compose up -d --build`.

Depois, no PC, troque `SERVER_URL` no `worker/.env` para `https://seu-dominio` e reinicie o worker.
O PC só faz conexões de saída, então não precisa abrir porta nenhuma no roteador.

### A instalação em produção (karaoke.imp-software.cloud)

Roda numa VPS compartilhada com outros apps, atrás do Caddy de lá, com `deploy/docker-compose.vps.yml`. Os scripts da
VPS (deploy, backup, sondas, alertas) ficam no repositório privado `vps-infra`.

- **Deploy automático**: push na `main` → CI verde → a imagem vai para `ghcr.io/jpmvale/karaoke:<commit>` →
  `.github/workflows/deploy.yml` pede a troca à VPS por SSH, com uma chave que só sabe publicar. Se o site não
  responder em 2 min, a VPS volta sozinha para a versão anterior e o workflow fica vermelho. Para publicar à mão:
  Actions → Deploy → Run workflow. Para desligar: variável `DEPLOY_ENABLED` do repositório diferente de `true`.
  Secrets usados: `VPS_HOST`, `VPS_DEPLOY_KEY`, `VPS_HOST_KEY`.
- **Backup**: todo dia, cifrado, fora da VPS. O banco vai inteiro (30 dias); cada música vai uma vez e de novo só
  quando muda. A cópia do banco com o site no ar é `node src/server/backup-db.ts <destino.db>`.
- **Monitoramento**: `GET /api/health` (banco, pasta de dados e disco; 503 se algo falhou) e
  `GET /api/health/worker`. PC desligado é normal e responde 200; 503 só com o PC **ligado** e as músicas sem
  andar: `parado` (10 min sem pegar a fila), `travado` (mais de 1h na mesma) ou `falhando` (3 erros seguidos).

### Levar a biblioteca de uma instalação para outra

Para copiar as músicas do servidor local do PC para a VPS (ou entre duas instalações), rode no PC, com o
venv do worker ativo:

```powershell
python scripts\importar_biblioteca.py --dados ..\app\data --servidor https://seu-dominio --token <WORKER_TOKEN da VPS>
```

Vão música, letra, capa, original e faixas separadas. Músicas que já existem no destino são puladas;
favoritos, playlists e histórico não vão (as contas das duas instalações são diferentes).

## Usando

1. **Pedir música**: envie um arquivo (MP3, FLAC, WAV, M4A, AAC ou OGG; dá para arrastar para a página) ou
   cole um **link do YouTube**. `Artista - Título.mp3` preenche os campos sozinho. O site recusa arquivos que
   não são áudio e avisa quando a música já está na biblioteca (mesmo arquivo ou mesmo vídeo).
2. A música entra na fila com a posição, a etapa atual (voz, instrumentos, coro…) e o tempo estimado, calculado
   pela média das últimas separações. Quem pediu recebe um aviso (e uma notificação do navegador) quando fica pronta.
3. Clique na capa para cantar. O player começa a tocar antes de baixar as faixas inteiras. A voz e o coro
   começam mutados (**Voz guia** e **Coro**). O **Mixer** tem volume e mute por faixa, **tom** (−6 a +6
   semitons, sem mudar a velocidade), **velocidade** (50% a 120%, sem mudar o tom), a sincronia da letra
   (salva no servidor, vale para todos) e o **microfone** com eco e gravação da apresentação.
   Atalhos: **Espaço** tocar/pausar, **←/→** 5s, **V** voz, **B** coro, **-/+** tom, **[/]** velocidade,
   **M** mixer, **F** tela cheia, **Esc** voltar.
4. **Letra errada?** No palco, ✎ abre a troca: escolha outro resultado do LRCLIB, cole uma letra ou
   **sincronize no ritmo** (a música toca e você toca na tela quando cada linha começa). A letra fica guardada
   no banco.
5. No ⋯ da capa: favoritar, playlists, pôr na fila da festa, baixar as faixas (ou a mixagem sem voz),
   separar todos os instrumentos ou separar de novo (com o coro).
6. **Festa**: monte a fila com quem canta cada música; ao fim de uma, o palco mostra a próxima e abre sozinho.
   **Modo TV** (menu do usuário): a TV mostra o palco e um código; no celular, **Controle remoto** com o código
   comanda tudo (tocar, pular, tom, voz, escolher a próxima).
7. **Pedidos**: lista de desejos para músicas que ninguém enviou; quem tiver o arquivo atende pelo próprio pedido.
8. O site é instalável no celular (Adicionar à tela inicial).

### Admin

- **Usuários e convites**: link de convite (a pessoa escolhe usuário e senha, vale 7 dias e uma vez) ou conta
  criada à mão com senha temporária, trocada no primeiro acesso.
- **Painel**: espaço em disco, tempo médio por separação, erros recentes, PCs conectados, limites por pessoa
  (pedidos na fila e espaço) e os **modelos de separação** usados pelo worker (voz, instrumentos e coro).
- Na fila, o admin passa músicas para a frente, reordena e cancela qualquer pedido, inclusive o que está
  separando.

### Worker: coro, YouTube, vários PCs e atualização automática

- **Coro**: depois da voz, o modelo `BACKING_MODEL` (padrão `mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt`)
  divide a voz em principal e coro. `BACKING_MODEL=off` desliga.
- **YouTube**: o worker baixa o áudio com o `yt-dlp` (instalado pelo `pip install -e .`). O YouTube exige um
  runtime de JavaScript para o yt-dlp: `winget install DenoLand.Deno`.
- **Vários PCs**: cada worker aparece pelo nome do computador (ou `WORKER_ID`); a fila já distribui as músicas.
- **Atualização**: com `AUTO_UPDATE=1`, o worker confere a `main` a cada 15 min; entre uma música e outra ele
  sai, o `start-worker.ps1` faz `git pull` (e reinstala as dependências se o `pyproject.toml` mudou) e o sobe de novo.

## Testes

```bash
cd app && npm test
```

Testes da API (contas, fila, worker, permissões, letra, festa, YouTube) e do vocoder de fase. A CI do GitHub
roda os testes, a checagem de tipos e o build a cada push.
