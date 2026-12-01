# Piper, la voix neuronale de la conversation vocale : un petit serveur HTTP qui transforme du texte en son (WAV), sur
# ton serveur, sans rien envoyer ailleurs (https://github.com/OHF-Voice/piper1-gpl). Construit par deploy/deploy.sh,
# une fois : les voix françaises sont téléchargées à la construction, le serveur n'a ensuite besoin d'aucun accès réseau.
FROM python:3.12-slim
RUN pip install --no-cache-dir 'piper-tts[http]==1.8.0' 'flask>=3,<4'
WORKDIR /voices
# Siwis (voix de femme) et Tom (voix d'homme), en qualité « medium » : naturelles, et rapides sur un petit processeur.
RUN python3 -m piper.download_voices --data-dir /voices fr_FR-siwis-medium fr_FR-tom-medium && chmod -R a+rX /voices
USER 1000:1000
EXPOSE 5000
CMD ["python3", "-m", "piper.http_server", "--host", "0.0.0.0", "--port", "5000", "--data-dir", "/voices", "-m", "fr_FR-siwis-medium"]
