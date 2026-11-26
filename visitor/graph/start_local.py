from socket import AF_INET, SOCK_STREAM, socket

import uvicorn

from app import app


if __name__ == "__main__":
    with socket(AF_INET, SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", access_log=False)
        print(port, flush=True)
        uvicorn.Server(config).run(sockets=[listener])
