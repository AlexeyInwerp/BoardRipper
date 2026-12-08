# Glossary

One row per term. The fill script pastes this table into every translation
request; a vetter changes a term here first, then re-fills. Keep rows short.

**German column (2026-11-30):** the words German repair technicians and the German
EDA translations share — "Boardview" stays an English word in German (08byte, rewa,
every forum), a test point is a *Messpunkt*, resistance is measured *gegen Masse*, a via
is a *Durchkontaktierung* (KiCad) with "Via" understood, a refdes is the
*Bauteilbezeichnung*. Sources: 08byte.com/de, mikrocontroller.net repair threads,
electronicwerkstatt forum, KiCad de.

**Russian column (2026-11-30):** the repair forums (vlab.su, remnout, mastervintik) and
KiCad ru. A boardview is *бордвью* (often written BoardView), a pin is *вывод* (slang
*ножка*), a via *переходное отверстие* (slang *переход*), a pad *контактная площадка*
(slang *пятак*), a refdes *позиционное обозначение* (slang *позиционник*), diode readings
are *диодная прозвонка* and a reading is *значение прозвонки*, resistance is *на землю*.
Net: *цепь* in the interface (KiCad, Altium ru, precise), while technicians also say
*сигнал* for a named line — both are understood.

**Spanish column (2026-12-08):** pcbcool.com/es PCB terminology for the board words (placa,
pista, vía, serigrafía, capa superior/inferior, punto de prueba, designador de referencia,
esquemático) and the Spanish-language repair guides (especialistamac.com, OpenBoardView
tutorials in Spanish) for the trade words: technicians keep "boardview" as is, measure in
"modo diodo", call a net a "red" (also "línea" in speech). Neutral Latin American Spanish,
"usted"-free imperatives as interfaces use them ("Abrir", "Buscar"). ProZ's glossary was
named as a source but refuses automated reading.

**Chinese column (2026-11-29):** taken from what Chinese repair technicians
actually use — the XZZ / 鑫智造 client manual (`PC 客户端说明书`, the most used
boardview tool in phone and laptop repair), 迅维 (chinafix) tutorials and the
BoardViewer (万能点位图) guides — not from EDA textbooks. The yueqihe fork's
dictionary was the first seed; where it disagreed with the trade (板图 for a
boardview, 网络 for a net) the trade word wins. Simplified Chinese; no
Traditional variants.

| English | de | zh-CN | ru | es | Note |
|---|---|---|---|---|---|
| boardview (file / drawing) | Boardview | 点位图 | бордвью | boardview | THE trade word (XZZ, BoardViewer, chinafix). Never 板图 / 板视图 |
| board (the PCB) | Platine | 电路板 | плата | placa | 主板 when a mainboard is meant; never 面板 / 白板 / 棋盘 / 委员会 |
| board (file) | Board | 点位图文件 | файл платы | archivo boardview | "open a board" = 打开点位图 |
| schematic (PDF) | Schaltplan | 原理图 | схема | esquemático | also 电路图 in speech; 图纸 = any drawing |
| component / part | Bauteil | 元件 | компонент | componente | 元器件 is the formal variant |
| reference designator (refdes) | Bauteilbezeichnung | 位号 | позиционное обозначение | designador de referencia | U1, C203 — never translated themselves |
| pin | Pin | 引脚 | вывод | pin | zh: 脚位 = the pad position, never 针; ru slang ножка |
| pad | Lötpad | 焊盘 | контактная площадка | pad | ru slang пятак |
| net | Netz | 信号 | цепь | red | zh: technicians say 信号, 网络 is the EDA word; ru: сигнал also said for a named line |
| highlight (a net) | hervorheben | 高亮 | подсветить | resaltar | 高亮显示 |
| trace | Leiterbahn | 走线 | дорожка | pista | copper traces = 铜皮走线 |
| layer / inner layer | Lage | 板层 / 第 N 层 | слой | capa / capa interna | XZZ counts layers from the top face |
| via | Durchkontaktierung | 过孔 | переходное отверстие | vía | de: "Via" understood; ru slang переход |
| copper pour / surface | Kupferfläche | 覆铜 | полигон | plano de cobre | 铜皮 in speech |
| silkscreen | Bestückungsdruck | 丝印 | шелкография | serigrafía |  |
| outline | Platinenumriss | 外形 | контур платы | contorno de placa | 电路板外形; 轮廓 for a part's outline |
| top / bottom (side) | Oberseite / Unterseite | 顶层 / 底层 | верх / низ | cara superior / cara inferior | also 正面 / 反面 in speech |
| flip (to the other side) | wenden | 翻面 | перевернуть | voltear | 翻转 = flip in general |
| mirror | spiegeln | 镜像 | отразить | reflejar | 水平镜像 (XZZ, for BGA measuring) |
| rotate CW / CCW | rechts / links drehen | 顺时针旋转 / 逆时针旋转 | повернуть вправо / влево | girar a la derecha / a la izquierda | XZZ: 顺转 90 度 / 逆转 90 度 |
| zoom in / out | vergrößern / verkleinern | 放大 / 缩小 | приблизить / отдалить | acercar / alejar |  |
| zoom to fit | einpassen | 适应窗口 | по размеру окна | ajustar a la ventana | XZZ: 填充窗口; PDF: 合适页面 |
| pan | verschieben | 平移 | сдвиг | desplazar | 拖动 = drag |
| test point | Messpunkt | 测试点 | тестовая точка | punto de prueba | TP 点 |
| diode reading / value | Diodenwert | 二极体值 | значение прозвонки | valor en modo diodo | zh: the trade word everywhere (XZZ, chinafix); ru: the mode is «диодная прозвонка» |
| resistance to ground | Widerstand gegen Masse | 对地阻值 | сопротивление на землю | resistencia a tierra | 阻值 = resistance value |
| voltage (reading) | Spannung | 电压 | напряжение | voltaje |  |
| connected components | verbundene Bauteile | 相连元件 | связанные компоненты | componentes conectados | XZZ menu: 查看所有连接点 |
| annotation / note | Anmerkung | 标注 | пометка | anotación | XZZ: 单点标注 / 多点标注 |
| jump to (PDF ↔ board) | springen zu | 跳转 | перейти | saltar a | XZZ: 点位图跳转 PDF |
| search / find | suchen | 搜索 / 查找 | поиск / найти | buscar | 模糊搜索 = fuzzy search |
| find next | weiter | 查找下一个 | найти далее | siguiente | PDF reader |
| select (a part) | auswählen | 选中 | выбрать | seleccionar |  |
| library | Bibliothek | 资料库 | библиотека | biblioteca | the file library; XZZ: 目录 (tree), 收藏夹 (favourites) |
| worklist | Arbeitsliste | 工作清单 | рабочий список | lista de trabajo |  |
| Butterfly (mode) | Butterfly | 蝴蝶模式 | режим «бабочка» | modo Butterfly | product word, keep; explain as 顶底层并排 |
| ribbon (the board's control bar) | Leiste | 工具栏 | панель | barra |  |
| sidebar | Seitenleiste | 侧边栏 | боковая панель | barra lateral |  |
| tab (panel tab) | Tab | 选项卡 | вкладка | pestaña |  |
| settings | Einstellungen | 设置 | настройки | ajustes |  |
| colour scheme | Farbschema | 配色 | цветовая схема | esquema de colores | XZZ: 配色设置 |
| notice / toast | Hinweis | 提示 | уведомление | aviso |  |
| update (software) | Update | 更新 | обновление | actualización |  |
| release / version | Version | 版本 | версия | versión |  |
| file / folder | Datei / Ordner | 文件 / 文件夹 | файл / папка | archivo / carpeta |  |
| open (a file) | öffnen | 打开 | открыть | abrir |  |
| undo / redo | rückgängig / wiederholen | 撤销 / 重做 | отменить / повторить | deshacer / rehacer |  |
| page (PDF) | Seite | 页 | страница | página | 前一页 / 后一页, 页码 |
| revision (several board versions in one file) | Revision | 修订版 | ревизия | revisión | the Revisions tab |
| bookmark (PDF) | Lesezeichen | 书签 | закладка | marcador |  |
| watermark (PDF) | Wasserzeichen | 水印 | водяной знак | marca de agua | the filter that hides them |
| night mode (PDF) | Nachtmodus | 夜间模式 | ночной режим | modo nocturno |  |
| fit to width (PDF) | an Breite anpassen | 适合页宽 | по ширине | ajustar al ancho |  |
| donor (PDF from another board) | Spender | 参考图纸 | донор | placa donante | a schematic of a similar board, searched for net names |
| bind / link (board ↔ PDF) | verknüpfen | 关联 | привязать | vincular | the ∞ button |
| hover tooltip | Hover-Info | 悬停信息 | подсказка при наведении | información al pasar el cursor |  |
| pin number | Pinnummer | 引脚号 | номер вывода | número de pin |  |
| reading (a measured value) | Messwert | 读数 | замер | medición | worklist readings: Ω, V, diode |
| mark (worklist row colour) | Markierung | 标记 | метка | marca |  |
| condition flag: water / surge | Wasser / Überspannung | 进水 / 过压 | залитие / перенапряжение | líquido / sobretensión | worklist flags on parts / nets |
| note (user text) | Notiz | 备注 | заметка | nota |  |
| minimap | Minikarte | 小地图 | мини-карта | minimapa |  |
| legend | Legende | 图例 | легенда | leyenda |  |
| history (navigation) | Verlauf | 历史记录 | история | historial |  |
| slide mode / markup | Folienmodus | 幻灯片模式 | режим слайда | modo diapositiva | annotate the view, save as PNG |
| ghost (hidden-side outline) | Geist | 背面透视 | призрак | fantasma | parts of the hidden side drawn faintly |
| dim (darken the rest) | abdunkeln | 调暗 | затемнить | atenuar |  |
| no connect (NC pin) | nicht verbunden | 未连接 | не подключён | sin conexión |  |
| ground (GND) | Masse | 地 | земля | tierra (GND) |  |
| power rail | Spannungsschiene | 电源 | шина питания | línea de alimentación | PP3V3 and friends |
| scan / index (library) | scannen / indexieren | 扫描 / 索引 | сканировать / индексировать | escanear / indexar |  |
| export (PNG) | exportieren | 导出 | экспорт | exportar |  |
| loading… | Lädt… | 加载中… | загрузка… | cargando… |  |
| settings preset (quality) | Vorgabe | 预设 | предустановка | preajuste | Quality / Balanced / Fast / Fastest |
| rendering | Darstellung | 渲染 | отрисовка | renderizado |  |
| anti-aliasing (MSAA) | Kantenglättung | 抗锯齿 | сглаживание | suavizado | keep "MSAA" in brackets |
| level of detail (LoD) | Detailstufe | 细节层级 | детализация | nivel de detalle | when labels appear as you zoom |
| frame rate / fps | Bildrate | 帧率 | частота кадров | fotogramas por segundo |  |
| cache | Cache | 缓存 | кэш | caché |  |
| theme | Farbschema | 主题 | тема | tema | board + interface colours |
| accent colour | Akzentfarbe | 强调色 | акцентный цвет | color de acento |  |
| opacity | Deckkraft | 不透明度 | непрозрачность | opacidad |  |
| stroke width | Strichstärke | 线宽 | толщина линии | grosor de línea |  |
| label (text on the board) | Beschriftung | 标签 | подпись | etiqueta | part / pin / net labels |
| pin colour rule / pin group | Pinfarben-Regel | 引脚配色规则 | правило цвета выводов | regla de color de pines |  |
| part type (R, C, U…) | Bauteiltyp | 元件类型 | тип компонента | tipo de componente |  |
| keyword | Stichwort | 关键词 | ключевое слово | palabra clave |  |
| keyboard shortcut | Tastenkürzel | 快捷键 | сочетание клавиш | atajo de teclado |  |
| sync (library mirror) | Synchronisierung | 同步 | синхронизация | sincronización | WebDAV pull |
| integration | Integration | 集成 | интеграция | integración | Settings ▸ Integrations: MCP, assistant |
| token (access) | Token | 令牌 | токен | token |  |
| pairing (browser ↔ server) | Kopplung | 配对 | сопряжение | emparejamiento |  |
| self-update / container image | Update / Image | 更新 / 镜像 | обновление / образ | actualización / imagen | Docker words stay Docker's |
| rollback | Rollback | 回退 | откат | reversión |  |
| reset to default | zurücksetzen | 恢复默认 | сбросить | restablecer |  |
| diagnostics / Debug log | Diagnose / Debug-Protokoll | 诊断 / 调试日志 | диагностика / журнал отладки | diagnóstico / registro de depuración | log lines themselves stay English |
| assistant (AI) | Assistent | 助手 | ассистент | asistente |  |
| API key | API-Schlüssel | API 密钥 | ключ API | clave de API |  |
| provider (AI) | Anbieter | 服务商 | провайдер | proveedor | DeepSeek, Anthropic… stay |
| calculator (Tools) | Rechner | 计算器 | калькулятор | calculadora |  |
| colour code (resistor) | Farbcode | 色环 | цветовая маркировка | código de colores |  |
| tolerance | Toleranz | 容差 | допуск | tolerancia |  |
| capacitance / resistance | Kapazität / Widerstand | 电容 / 阻值 | ёмкость / сопротивление | capacidad / resistencia |  |
