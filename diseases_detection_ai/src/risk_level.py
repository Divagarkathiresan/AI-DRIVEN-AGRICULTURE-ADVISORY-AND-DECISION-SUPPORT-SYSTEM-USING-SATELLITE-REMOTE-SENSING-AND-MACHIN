"""Risk assessment from knowledge base severity and local conditions."""

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Tuple

KNOWLEDGE_BASE = Path(__file__).resolve().parents[1] / "knowledge_base" / "disease_info.json"
SEVERITY_RISK = {
    "None": "Low",
    "Medium": "Medium",
    "Medium to High": "High",
    "High": "High",
    "Very High": "High",
}


class RiskLevelCalculator:
    def __init__(self, knowledge_base_path=KNOWLEDGE_BASE):
        records = json.loads(Path(knowledge_base_path).read_text(encoding="utf-8"))["diseases"]
        self.disease_info = {record["class_name"]: record for record in records}
        self.base_risks = {
            name: SEVERITY_RISK[record["severity"]]
            for name, record in self.disease_info.items()
        }

    def calculate_enhanced_risk(self, predicted_class, confidence, weather_data, growth_stage):
        base_risk = self.base_risks[predicted_class]
        weather_risk, weather_factors = self._assess_weather_risk(predicted_class, weather_data)
        stage_risk, stage_factors = self._assess_growth_stage_risk(predicted_class, growth_stage or "")
        multiplier = weather_risk * stage_risk
        risk = self._adjust_risk_level(base_risk, multiplier)
        return {
            "risk_level": risk,
            "base_risk": base_risk,
            "confidence": confidence,
            "disease_severity": self.disease_info[predicted_class]["severity"],
            "risk_factors": weather_factors + stage_factors,
            "risk_multiplier": multiplier,
            "assessment_timestamp": datetime.now(timezone.utc).isoformat(),
            "recommendations": self._get_risk_recommendations(risk, predicted_class),
        }

    def _assess_weather_risk(self, predicted_class: str, weather_data: Dict) -> Tuple[float, List[str]]:
        """Assess weather-based risk factors"""
        risk_multiplier = 1.0
        factors = []
        
        humidity = weather_data.get('humidity')
        temperature = weather_data.get('temperature')
        rainfall = weather_data.get('rainfall')
        
        has_humidity_and_temperature = humidity is not None and temperature is not None

        # Disease-specific weather risk
        if 'Late_Blight' in predicted_class or 'Late_blight' in predicted_class:
            # Late blight thrives in cool, humid conditions
            if has_humidity_and_temperature and humidity > 80 and temperature < 20:
                risk_multiplier *= 1.5
                factors.append("High humidity and cool temperature favor late blight")
            if rainfall is not None and rainfall > 10:
                risk_multiplier *= 1.3
                factors.append("Recent rainfall increases late blight risk")
        
        elif 'rust' in predicted_class.lower():
            # Rust diseases favor cool, humid conditions
            if has_humidity_and_temperature and humidity > 70 and 15 < temperature < 25:
                risk_multiplier *= 1.4
                factors.append("Cool, humid conditions favor rust development")
        
        elif 'Early_Blight' in predicted_class or 'Early_blight' in predicted_class:
            # Early blight thrives in warm, humid conditions
            if has_humidity_and_temperature and humidity > 75 and temperature > 25:
                risk_multiplier *= 1.4
                factors.append("Warm, humid conditions favor early blight")
        
        elif 'Spider_mites' in predicted_class:
            # Spider mites thrive in hot, dry conditions
            if has_humidity_and_temperature and humidity < 40 and temperature > 30:
                risk_multiplier *= 1.6
                factors.append("Hot, dry conditions favor spider mite infestations")
        
        return risk_multiplier, factors
    
    def _assess_growth_stage_risk(self, predicted_class: str, growth_stage: str) -> Tuple[float, List[str]]:
        """Assess growth stage-based risk factors"""
        risk_multiplier = 1.0
        factors = []
        
        # Critical growth stages for different diseases
        if growth_stage.lower() in ['flowering', 'fruit_development']:
            if 'Late_Blight' in predicted_class or 'Late_blight' in predicted_class:
                risk_multiplier *= 1.3
                factors.append("Late blight is particularly damaging during flowering/fruiting")
            
            elif 'virus' in predicted_class.lower():
                risk_multiplier *= 1.4
                factors.append("Viral infections during flowering severely impact yield")
        
        elif growth_stage.lower() in ['seedling', 'early_vegetative']:
            risk_multiplier *= 1.2
            factors.append("Young plants are more vulnerable to disease damage")
        
        return risk_multiplier, factors
    
    def _adjust_risk_level(self, base_risk: str, multiplier: float) -> str:
        """Adjust risk level based on multiplier"""
        risk_levels = ['Low', 'Medium', 'High']
        current_index = risk_levels.index(base_risk)
        
        if multiplier >= 1.5:
            # Increase risk level
            new_index = min(current_index + 1, len(risk_levels) - 1)
        elif multiplier <= 0.7:
            # Decrease risk level
            new_index = max(current_index - 1, 0)
        else:
            new_index = current_index
        
        return risk_levels[new_index]
    
    def _get_risk_recommendations(self, risk_level: str, predicted_class: str) -> List[str]:
        """Get recommendations based on risk level"""
        recommendations = []
        
        if risk_level == 'High':
            recommendations.extend([
                "🚨 IMMEDIATE ACTION REQUIRED",
                "Apply appropriate treatment immediately",
                "Monitor field daily for disease spread",
                "Consider emergency harvest if disease is severe",
                "Consult agricultural extension services"
            ])
        
        elif risk_level == 'Medium':
            recommendations.extend([
                "⚠️ MONITOR CLOSELY",
                "Apply preventive treatments",
                "Increase monitoring frequency",
                "Prepare for potential treatment application",
                "Check weather forecasts for favorable disease conditions"
            ])
        
        else:  # Low risk
            recommendations.extend([
                "✅ CONTINUE MONITORING",
                "Maintain regular field inspections",
                "Follow standard preventive practices",
                "Keep treatment options ready"
            ])
        
        if 'healthy' not in predicted_class.lower():
            recommendations.extend(self.disease_info[predicted_class]['solutions'][:3])
        return recommendations
