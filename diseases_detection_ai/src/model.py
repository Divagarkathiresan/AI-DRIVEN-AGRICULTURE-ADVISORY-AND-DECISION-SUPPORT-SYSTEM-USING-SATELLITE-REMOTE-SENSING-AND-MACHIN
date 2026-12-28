"""
ResNet50 model architecture for crop disease detection
"""

from pathlib import Path

import torch
import torch.nn as nn
import torchvision.models as models
from torchvision.models import ResNet50_Weights


class CropDiseaseResNet50(nn.Module):
    """ResNet50 model for crop disease classification"""
    
    def __init__(self, num_classes, pretrained=True, freeze_features=True):
        """
        Args:
            num_classes: Number of disease classes
            pretrained: Use ImageNet pretrained weights
            freeze_features: Freeze feature extraction layers initially
        """
        super(CropDiseaseResNet50, self).__init__()
        
        # Load pretrained ResNet50
        if pretrained:
            self.resnet = models.resnet50(weights=ResNet50_Weights.IMAGENET1K_V2)
        else:
            self.resnet = models.resnet50(weights=None)
        
        # Freeze feature extraction layers if specified
        if freeze_features:
            for param in self.resnet.parameters():
                param.requires_grad = False
        
        # Replace the final fully connected layer to match saved v2 model architecture
        num_features = self.resnet.fc.in_features
        self.resnet.fc = nn.Sequential(
            nn.Dropout(0.5),                    # 0
            nn.Linear(num_features, 1024),      # 1
            nn.BatchNorm1d(1024),               # 2
            nn.ReLU(inplace=True),              # 3
            nn.Dropout(0.3),                    # 4
            nn.Linear(1024, 512),               # 5
            nn.BatchNorm1d(512),                # 6
            nn.ReLU(inplace=True),              # 7
            nn.Dropout(0.2),                    # 8
            nn.Linear(512, num_classes)         # 9
        )
        
        # Store number of classes
        self.num_classes = num_classes
        
    def forward(self, x):
        """Forward pass"""
        return self.resnet(x)
    
    def unfreeze_features(self):
        """Unfreeze all layers for fine-tuning"""
        for param in self.resnet.parameters():
            param.requires_grad = True
    
    def freeze_features(self):
        """Freeze feature extraction layers"""
        for name, param in self.resnet.named_parameters():
            if 'fc' not in name:  # Don't freeze the classifier
                param.requires_grad = False
    
def create_model(num_classes, pretrained=True, device='cpu'):
    """Create and initialize the model"""
    
    model = CropDiseaseResNet50(
        num_classes=num_classes,
        pretrained=pretrained,
        freeze_features=True
    )
    
    # Move to device
    model = model.to(device)
    
    return model

def get_model_summary(model, input_size=(3, 224, 224)):
    """Print model summary"""
    
    total_params = sum(p.numel() for p in model.parameters())
    trainable_params = sum(p.numel() for p in model.parameters() if p.requires_grad)
    
    print("=" * 60)
    print("MODEL SUMMARY")
    print("=" * 60)
    print(f"Model: ResNet50 for Crop Disease Detection")
    print(f"Input size: {input_size}")
    print(f"Number of classes: {model.num_classes}")
    print(f"Total parameters: {total_params:,}")
    print(f"Trainable parameters: {trainable_params:,}")
    print(f"Non-trainable parameters: {total_params - trainable_params:,}")
    print("=" * 60)
    
    return {
        'total_params': total_params,
        'trainable_params': trainable_params,
        'non_trainable_params': total_params - trainable_params
    }

class ModelCheckpoint:
    """Save best model checkpoints during training"""
    
    def __init__(self, filepath, class_names, monitor='val_accuracy', mode='max', save_best_only=True):
        self.filepath = filepath
        self.class_names = class_names
        self.monitor = monitor
        self.mode = mode
        self.save_best_only = save_best_only
        self.best_score = float('-inf') if mode == 'max' else float('inf')
        
    def __call__(self, model, optimizer, epoch, metrics):
        """Save checkpoint if current score is better"""
        
        current_score = metrics.get(self.monitor, 0)
        
        is_better = False
        if self.mode == 'max':
            is_better = current_score > self.best_score
        else:
            is_better = current_score < self.best_score
        
        if not self.save_best_only or is_better:
            if is_better:
                self.best_score = current_score
                
            checkpoint = {
                'epoch': epoch,
                'class_names': list(self.class_names),
                'model_state_dict': model.state_dict(),
                'optimizer_state_dict': optimizer.state_dict(),
                'metrics': metrics,
                'best_score': self.best_score
            }
            
            torch.save(checkpoint, self.filepath)
            
            if is_better:
                print(f"Saved new best model with {self.monitor}: {current_score:.4f}")
            
            return True
        
        return False

def load_checkpoint(filepath, device="cpu", supported_classes=None):
    """Load a checkpoint with explicit class ordering and verified model weights."""
    with Path(filepath).open("rb") as file:
        if file.read(42).startswith(b"version https://git-lfs.github.com/spec/"):
            raise ValueError("Found a Git LFS pointer in place of trained weights")
        file.seek(0)
        checkpoint = torch.load(file, map_location="cpu", weights_only=True)

    class_names = checkpoint.get("class_names") if isinstance(checkpoint, dict) else None
    if (
        not isinstance(class_names, (list, tuple)) or not class_names
        or any(not isinstance(name, str) or not name for name in class_names)
        or len(set(class_names)) != len(class_names)
    ):
        raise ValueError("Checkpoint requires a non-empty, unique class_names list")
    if supported_classes is not None and not set(class_names) <= set(supported_classes):
        raise ValueError("Checkpoint class_names are missing from the knowledge base")

    model = create_model(num_classes=len(class_names), pretrained=False)
    model.load_state_dict(checkpoint["model_state_dict"], strict=True)
    return model.to(device).eval(), list(class_names)
