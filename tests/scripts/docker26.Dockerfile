FROM docker:26.1.3-dind@sha256:76ba10a4aed708c7b2db09d45740d711edf707f7368f6808bd32a53eaed33404
RUN apk add --no-cache python3 openssh-server openssh-client shadow \
    && useradd -m -s /bin/sh operator && passwd -d operator
ENTRYPOINT ["dockerd-entrypoint.sh"]
CMD ["dockerd", "--host=unix:///var/run/docker.sock"]
