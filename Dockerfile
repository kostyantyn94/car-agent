FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# node має право писати: eval зберігає результати в eval/results
COPY --chown=node:node . .
USER node
EXPOSE 3000
CMD ["node", "src/index.js"]
