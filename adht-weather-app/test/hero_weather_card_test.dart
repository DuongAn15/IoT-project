import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:weather_monitoring/data/models/weather_current_model.dart';
import 'package:weather_monitoring/views/widgets/current/hero_weather_card.dart';

final _reading = WeatherCurrentModel(
  stationId: 'adht_weather_01',
  stationName: 'Trạm 01',
  timestamp: DateTime(2026, 12, 14, 12),
  temperature: 25.4,
  humidity: 70,
  rainfall: 0,
  windSpeed: 0,
);

Finder _painter<T>() => find.byWidgetPredicate(
  (widget) => widget is CustomPaint && widget.painter is T,
);

Widget _card(DateTime Function() now, {double rain = 0}) => MaterialApp(
  theme: ThemeData.light(),
  home: Scaffold(
    body: HeroWeatherCard(
      current: _reading.copyWith(rainfall: rain),
      currentTime: now,
    ),
  ),
);

void main() {
  for (final hour in [0, 5, 6, 18, 19, 23]) {
    testWidgets('uses phone hour $hour in light mode', (tester) async {
      await tester.pumpWidget(_card(() => DateTime(2026, 12, 14, hour)));
      final night = hour < 6 || hour >= 19;
      expect(
        _painter<NightCutscenePainter>(),
        night ? findsOneWidget : findsNothing,
      );
      expect(
        _painter<SunnyCutscenePainter>(),
        night ? findsNothing : findsOneWidget,
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  for (final hour in [12, 21]) {
    testWidgets('rain takes priority at $hour', (tester) async {
      await tester.pumpWidget(
        _card(() => DateTime(2026, 12, 14, hour), rain: 1),
      );
      expect(_painter<RainCutscenePainter>(), findsOneWidget);
      expect(_painter<NightCutscenePainter>(), findsNothing);
      expect(_painter<SunnyCutscenePainter>(), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  for (final hour in [6, 19]) {
    testWidgets('switches at $hour while dashboard stays open', (tester) async {
      var now = DateTime(2026, 12, 14, hour - 1, 59, 59);
      await tester.pumpWidget(_card(() => now));
      expect(
        _painter<NightCutscenePainter>(),
        hour == 6 ? findsOneWidget : findsNothing,
      );
      now = DateTime(2026, 12, 14, hour);
      await tester.pump(const Duration(seconds: 1));
      expect(
        _painter<NightCutscenePainter>(),
        hour == 19 ? findsOneWidget : findsNothing,
      );
      expect(
        _painter<SunnyCutscenePainter>(),
        hour == 6 ? findsOneWidget : findsNothing,
      );
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  testWidgets('refreshes phone time immediately after resuming', (
    tester,
  ) async {
    var now = DateTime(2026, 12, 14, 18);
    await tester.pumpWidget(_card(() => now));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    now = DateTime(2026, 12, 14, 21);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump();
    expect(_painter<NightCutscenePainter>(), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
