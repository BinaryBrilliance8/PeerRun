FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 g++ coreutils && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 run.sh /usr/local/bin/peer-run
WORKDIR /work
USER 65532:65532
ENTRYPOINT ["/usr/bin/timeout","-s","KILL","5s","/usr/local/bin/peer-run"]
CMD ["selftest"]
