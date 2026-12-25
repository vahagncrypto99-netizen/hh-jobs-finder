.PHONY: schedule run dry test

# Параметры пайплайна (дефолты берутся из config/config.yaml → defaults):
#   make run W=3 C=5      — воркеры и лимит вакансий
#   make dry W=2 C=3      — тот же пайплайн, но без реальных откликов
W ?=
C ?=
N ?=

# Запустить пайплайн от А до Я (сбор → анализ → письма → отклики) с живым логом шагов
run:
	./bin/hh-snipe-work $(if $(W),--w=$(W)) $(if $(C),-c $(C)) --verbose

# Прогон без отправки откликов (проверка вердиктов и писем) с живым логом шагов
dry:
	./bin/hh-snipe-work $(if $(W),--w=$(W)) $(if $(C),-c $(C)) --dry-run --verbose

# Запустить планировщик; если уже загружен/выполняется — перезапустить
# (bootout внутри install.sh снимает и активный процесс, и старое расписание)
schedule:
	./bin/install-schedule.sh

# --- Тесты скиллов на реальных вакансиях и реальном резюме ---
#
#   make test architecture    — границы слоёв (без ИИ, мгновенно)
#   make test domain          — юнит-сюита домена, граничные случаи (без ИИ, мгновенно)
#   make test lint            — Gate 1 по всем письмам реестра (без ИИ, мгновенно)
#   make test letter          — написать письма для реальных вакансий и проверить
#   make test ai-check        — сверить ru-ai-check с детерминированным гейтом
#   make test prefilter       — сверить пре-фильтр с историей реестра (без ИИ, мгновенно)
#   make test                 — всё подряд
#   make test history         — динамика прогонов
#   make test accept SUITE=x  — зафиксировать последний прогон как точку возврата
#
#   N=5 — сколько кейсов брать (для letter и ai-check)
test:
	@./tests/run.sh $(filter-out test,$(MAKECMDGOALS)) $(if $(N),--count=$(N)) $(if $(SUITE),--suite=$(SUITE))

# Второе слово в `make test letter` — не цель, а аргумент: гасим его,
# иначе make попытается собрать несуществующую цель `letter`.
%:
	@:
