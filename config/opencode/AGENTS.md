# Инструкции для всех сессий OpenCode

## Браузер

Браузер — CLI `chrome-devtools` (скилл `chrome-devtools-cli`). В одном каталоге могут работать несколько агентов, поэтому у каждой сессии свой браузер: перед первой командой получи id через `uuidgen` и передавай `--sessionId=<id>` во все команды `chrome-devtools`. Без него команда попадёт в общий браузер. Когда задача сделана, останови свой браузер: `chrome-devtools stop --sessionId=<id>`.

## Glean

CLI `glean` ищет по внутренним источникам JetBrains: Slack, Google Drive, GitHub, Employee Guide, блоги Space, статьи YouTrack. Иди туда, когда ответ может быть во внутренней переписке или документах: кто отвечает, как принято, где описано, почему так решили. Сначала загрузи скилл `glean-cli`; если тула `skill` у тебя нет, выполни `glean agent-help`. Задачи YouTrack читай через CLI `youtrack`, сборки — через CLI `teamcity`, публичную документацию — через `websearch`.
